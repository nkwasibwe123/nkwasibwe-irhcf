"use strict";

const crypto = require("node:crypto");

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;

function canonicalRequest({ method, path, timestamp, nonce }) {
  return [String(method || "").toUpperCase(), String(path || ""), String(timestamp || ""), String(nonce || "")].join("\n");
}

function verifyDeviceRequestSignature({ publicKeyJwk, method, path, timestamp, nonce, signature, now = Date.now() } = {}) {
  const time = Number(timestamp);
  if (!Number.isSafeInteger(time) || Math.abs(now - time) > MAX_CLOCK_SKEW_MS) return false;
  if (typeof nonce !== "string" || !NONCE_PATTERN.test(nonce)) return false;
  if (typeof signature !== "string" || !/^[A-Za-z0-9_-]{80,100}$/.test(signature)) return false;
  try {
    const publicKey = crypto.createPublicKey({ key: publicKeyJwk, format: "jwk" });
    const message = canonicalRequest({ method, path, timestamp: time, nonce });
    return crypto.verify("sha256", Buffer.from(message, "utf8"),
      { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
  } catch { return false; }
}

function createNccDeviceProofMiddleware({ pool, clock = () => Date.now(), allowUnboundForBootstrap = false } = {}) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("A PostgreSQL query interface is required.");
  return async function nccDeviceProof(req, res, next) {
    const userId = Number(req.user?.id);
    const deviceId = String(req.get("X-NCC-Device-ID") || "");
    const timestamp = String(req.get("X-NCC-Timestamp") || "");
    const nonce = String(req.get("X-NCC-Nonce") || "");
    const signature = String(req.get("X-NCC-Signature") || "");
    if (!Number.isSafeInteger(userId) || userId < 1) {
      return res.status(401).json({ success: false, code: "NCC_AUTH_REQUIRED" });
    }
    if (!/^[0-9a-f-]{36}$/i.test(deviceId)) {
      return res.status(401).json({ success: false, code: "NCC_DEVICE_PROOF_REQUIRED" });
    }
    try {
      const result = await pool.query(
        "SELECT device_id,status,public_key_jwk FROM ncc_device_bindings WHERE user_id=$1 LIMIT 1",
        [userId, deviceId]
      );
      const binding = result.rows?.[0];
      if (!binding && allowUnboundForBootstrap) return next();
      if (!binding || binding.status !== "active" || String(binding.device_id) !== deviceId || !verifyDeviceRequestSignature({
        publicKeyJwk: binding.public_key_jwk, method: req.method,
        path: req.originalUrl || req.path, timestamp, nonce, signature, now: clock()
      })) {
        return res.status(401).json({ success: false, code: "NCC_DEVICE_PROOF_INVALID" });
      }
      const nonceHash = crypto.createHash("sha256").update(nonce, "utf8").digest("hex");
      const inserted = await pool.query(
        `INSERT INTO ncc_device_request_nonces(user_id,device_id,nonce_hash,expires_at)
         VALUES($1,$2,$3,CURRENT_TIMESTAMP + INTERVAL '10 minutes')
         ON CONFLICT(user_id,device_id,nonce_hash) DO NOTHING RETURNING nonce_hash`,
        [userId, deviceId, nonceHash]
      );
      if (!inserted.rows?.length) {
        return res.status(409).json({ success: false, code: "NCC_DEVICE_REQUEST_REPLAYED" });
      }
      res.setHeader("Cache-Control", "no-store");
      return next();
    } catch (error) {
      // Fail closed: a database outage must never silently downgrade to bearer-only auth.
      return res.status(503).json({ success: false, code: "NCC_DEVICE_PROOF_UNAVAILABLE" });
    }
  };
}

async function ensureNccDeviceProofSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ncc_device_request_nonces (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_id UUID NOT NULL REFERENCES ncc_device_bindings(device_id) ON DELETE CASCADE,
      nonce_hash CHAR(64) NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(user_id,device_id,nonce_hash)
    );
    CREATE INDEX IF NOT EXISTS idx_ncc_device_request_nonces_expiry
      ON ncc_device_request_nonces(expires_at);
  `);
}

module.exports = {
  createNccDeviceProofMiddleware, ensureNccDeviceProofSchema,
  canonicalRequest, verifyDeviceRequestSignature, MAX_CLOCK_SKEW_MS
};
