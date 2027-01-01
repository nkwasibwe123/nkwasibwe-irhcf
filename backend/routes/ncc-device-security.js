"use strict";
const express = require("express");
const crypto = require("node:crypto");

const DEVICE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NONCE_RE = /^[A-Za-z0-9_-]{20,128}$/;
const MAX_CLOCK_SKEW_MS = 300000;
const NONCE_TTL_MS = 600000;
const CHALLENGE_TTL_MS = 300000;
let lastNonceCleanupAt = 0;

function decodeSignature(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{80,100}$/.test(value)) throw new Error("Invalid signature encoding.");
  const signature = Buffer.from(value, "base64url");
  if (signature.length !== 64) throw new Error("Invalid ECDSA signature length.");
  return signature;
}
function importP256PublicKey(jwk) {
  if (!jwk || typeof jwk !== "object" || jwk.kty !== "EC" || jwk.crv !== "P-256" ||
      typeof jwk.x !== "string" || typeof jwk.y !== "string" || Object.hasOwn(jwk, "d")) {
    throw new Error("A public-only P-256 JWK is required.");
  }
  return crypto.createPublicKey({ key: jwk, format: "jwk" });
}
function canonicalRequest(method, path, timestamp, nonce, bodyHash) {
  return [method, path, String(timestamp), nonce, bodyHash].join("\n");
}
async function ensureNccDeviceSchema(pool) {
  await pool.query("CREATE TABLE IF NOT EXISTS ncc_devices (id UUID PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,public_jwk JSONB NOT NULL,status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked')),created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),last_seen_at TIMESTAMPTZ,revoked_at TIMESTAMPTZ)");
  await pool.query("CREATE INDEX IF NOT EXISTS ncc_devices_user_status_idx ON ncc_devices(user_id,status)");
  await pool.query("CREATE TABLE IF NOT EXISTS ncc_device_challenges (id UUID PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,challenge TEXT NOT NULL,expires_at TIMESTAMPTZ NOT NULL,consumed_at TIMESTAMPTZ,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE INDEX IF NOT EXISTS ncc_device_challenges_expiry_idx ON ncc_device_challenges(expires_at)");
  await pool.query("CREATE TABLE IF NOT EXISTS ncc_device_nonces (device_id UUID NOT NULL REFERENCES ncc_devices(id) ON DELETE CASCADE,nonce TEXT NOT NULL,expires_at TIMESTAMPTZ NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),PRIMARY KEY(device_id,nonce))");
  await pool.query("CREATE INDEX IF NOT EXISTS ncc_device_nonces_expiry_idx ON ncc_device_nonces(expires_at)");
}
function createNccDeviceRouter({ pool, authenticateToken } = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") throw new Error("NCC device router requires a PostgreSQL pool.");
  if (typeof authenticateToken !== "function") throw new Error("NCC device router requires authentication middleware.");
  const router = express.Router();
  router.use(authenticateToken);
  router.post("/challenge", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const userId = Number(req.user?.id);
    if (!Number.isSafeInteger(userId) || userId <= 0) return res.status(401).json({ success:false, code:"NCC_AUTH_REQUIRED" });
    const id = crypto.randomUUID(), challenge = crypto.randomBytes(32).toString("base64url");
    try {
      await pool.query("DELETE FROM ncc_device_challenges WHERE expires_at < NOW() OR consumed_at IS NOT NULL");
      await pool.query("INSERT INTO ncc_device_challenges(id,user_id,challenge,expires_at) VALUES($1,$2,$3,NOW()+($4*INTERVAL '1 millisecond'))", [id,userId,challenge,CHALLENGE_TTL_MS]);
      return res.status(201).json({ success:true, challengeId:id, challenge, expiresInSeconds:300 });
    } catch (_) { return res.status(503).json({ success:false, code:"NCC_CHALLENGE_UNAVAILABLE" }); }
  });
  router.post("/enroll", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const userId=Number(req.user?.id), challengeId=String(req.body?.challengeId||""), publicJwk=req.body?.publicKey;
    if (!Number.isSafeInteger(userId)||userId<=0||!DEVICE_ID_RE.test(challengeId)) return res.status(400).json({success:false,code:"NCC_ENROLLMENT_INVALID"});
    let publicKey, signature;
    try { publicKey=importP256PublicKey(publicJwk); signature=decodeSignature(req.body?.signature); }
    catch (_) { return res.status(400).json({success:false,code:"NCC_PUBLIC_KEY_OR_PROOF_INVALID"}); }
    let client;
    try {
      client=await pool.connect(); await client.query("BEGIN");
      const found=await client.query("SELECT id,challenge,expires_at,consumed_at FROM ncc_device_challenges WHERE id=$1 AND user_id=$2 FOR UPDATE",[challengeId,userId]);
      const row=found.rows[0];
      if (!row||row.consumed_at||new Date(row.expires_at).getTime()<=Date.now()) { await client.query("ROLLBACK"); return res.status(401).json({success:false,code:"NCC_CHALLENGE_INVALID_OR_EXPIRED"}); }
      const valid=crypto.verify("sha256",Buffer.from(row.challenge,"utf8"),{key:publicKey,dsaEncoding:"ieee-p1363"},signature);
      if (!valid) { await client.query("ROLLBACK"); return res.status(401).json({success:false,code:"NCC_PROOF_OF_POSSESSION_FAILED"}); }
      const deviceId=crypto.randomUUID();
      await client.query("UPDATE ncc_device_challenges SET consumed_at=NOW() WHERE id=$1",[challengeId]);
      await client.query("INSERT INTO ncc_devices(id,user_id,public_jwk,status) VALUES($1,$2,$3::jsonb,'active')",[deviceId,userId,JSON.stringify({kty:publicJwk.kty,crv:publicJwk.crv,x:publicJwk.x,y:publicJwk.y,ext:true,key_ops:[]})]);
      await client.query("COMMIT");
      return res.status(201).json({success:true,deviceId,enrolled:true});
    } catch (_) {
      if (client) { try { await client.query("ROLLBACK"); } catch (_) {} }
      return res.status(503).json({success:false,code:"NCC_ENROLLMENT_UNAVAILABLE"});
    } finally { if (client) { try { client.release(); } catch (_) {} } }
  });
  router.get("/", async (req,res) => {
    res.setHeader("Cache-Control","no-store");
    try { const result=await pool.query("SELECT id,status,created_at,last_seen_at,revoked_at FROM ncc_devices WHERE user_id=$1 ORDER BY created_at DESC",[Number(req.user.id)]); return res.json({success:true,devices:result.rows}); }
    catch (_) { return res.status(503).json({success:false,code:"NCC_DEVICE_LIST_UNAVAILABLE"}); }
  });
  router.delete("/:deviceId", async (req,res) => {
    res.setHeader("Cache-Control","no-store");
    if (!DEVICE_ID_RE.test(String(req.params.deviceId||""))) return res.status(400).json({success:false,code:"NCC_DEVICE_ID_INVALID"});
    try {
      const result=await pool.query("UPDATE ncc_devices SET status='revoked',revoked_at=NOW() WHERE id=$1 AND user_id=$2 AND status='active' RETURNING id",[req.params.deviceId,Number(req.user.id)]);
      if (!result.rowCount) return res.status(404).json({success:false,code:"NCC_DEVICE_NOT_FOUND"});
      return res.json({success:true,revoked:true});
    } catch (_) { return res.status(503).json({success:false,code:"NCC_DEVICE_REVOKE_UNAVAILABLE"}); }
  });
  return router;
}
function createNccDeviceSigningMiddleware({ pool } = {}) {
  if (!pool || typeof pool.query !== "function") throw new Error("NCC signing middleware requires a PostgreSQL pool.");
  return async function nccDeviceSigning(req,res,next) {
    const deviceId=String(req.get("X-NCC-Device-ID")||""), timestampText=String(req.get("X-NCC-Timestamp")||"");
    const nonce=String(req.get("X-NCC-Nonce")||""), signatureText=String(req.get("X-NCC-Signature")||"");
    const timestamp=Number(timestampText), userId=Number(req.user?.id);
    if (!Number.isSafeInteger(userId)||userId<=0||!DEVICE_ID_RE.test(deviceId)||!/^\d{13}$/.test(timestampText)||
        !Number.isSafeInteger(timestamp)||Math.abs(Date.now()-timestamp)>MAX_CLOCK_SKEW_MS||!NONCE_RE.test(nonce)) {
      return res.status(401).json({success:false,code:"NCC_DEVICE_SIGNATURE_REQUIRED"});
    }
    let signature;
    try { signature=decodeSignature(signatureText); }
    catch (_) { return res.status(401).json({success:false,code:"NCC_SIGNATURE_INVALID"}); }
    try {
      const found=await pool.query("SELECT public_jwk,status FROM ncc_devices WHERE id=$1 AND user_id=$2 LIMIT 1",[deviceId,userId]);
      if (!found.rows.length) return res.status(401).json({success:false,code:"NCC_DEVICE_ENROLLMENT_REQUIRED"});
      if (found.rows[0].status!=="active") return res.status(403).json({success:false,code:"NCC_DEVICE_REVOKED",error:"This device has been revoked. Re-enroll only after confirming this device is trusted."});
      const publicKey=importP256PublicKey(found.rows[0].public_jwk);
      const body=Buffer.isBuffer(req.rawBody)?req.rawBody:Buffer.alloc(0);
      const bodyHash=crypto.createHash("sha256").update(body).digest("hex");
      const method=String(req.method).toUpperCase(), signedPath=req.originalUrl;
      const canonical=canonicalRequest(method,signedPath,timestampText,nonce,bodyHash);
      if (!crypto.verify("sha256",Buffer.from(canonical,"utf8"),{key:publicKey,dsaEncoding:"ieee-p1363"},signature)) {
        return res.status(401).json({success:false,code:"NCC_SIGNATURE_INVALID"});
      }
      if (Date.now()-lastNonceCleanupAt>=60000) {
        await pool.query("DELETE FROM ncc_device_nonces WHERE expires_at < NOW()");
        lastNonceCleanupAt=Date.now();
      }
      const consumed=await pool.query("WITH locked_device AS (SELECT id FROM ncc_devices WHERE id=$1 AND user_id=$2 AND status='active' FOR UPDATE), inserted_nonce AS (INSERT INTO ncc_device_nonces(device_id,nonce,expires_at) SELECT id,$3,NOW()+($4*INTERVAL '1 millisecond') FROM locked_device ON CONFLICT(device_id,nonce) DO NOTHING RETURNING device_id), updated_device AS (UPDATE ncc_devices AS d SET last_seen_at=NOW() FROM inserted_nonce AS n WHERE d.id=n.device_id AND d.user_id=$2 AND d.status='active' RETURNING d.id) SELECT id FROM updated_device",[deviceId,userId,nonce,NONCE_TTL_MS]);
      if (consumed.rowCount!==1) return res.status(409).json({success:false,code:"NCC_NONCE_REPLAYED_OR_DEVICE_REVOKED"});
      return next();
    } catch (_) { return res.status(503).json({success:false,code:"NCC_DEVICE_SECURITY_UNAVAILABLE"}); }
  };
}
module.exports={ensureNccDeviceSchema,createNccDeviceRouter,createNccDeviceSigningMiddleware,canonicalRequest,importP256PublicKey};
