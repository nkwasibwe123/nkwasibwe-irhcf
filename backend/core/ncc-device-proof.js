"use strict";

const crypto = require("node:crypto");

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;

function requestBodyHash(req) {
  const raw = Buffer.isBuffer(req.rawBody)
    ? req.rawBody
    : Buffer.from(req.body === undefined ? "" : JSON.stringify(req.body), "utf8");
  return crypto.createHash("sha256").update(raw).digest("hex");
}

function canonicalRequest({ method, path, timestamp, nonce, bodyHash = "" }) {
  return [String(method || "").toUpperCase(), String(path || ""), String(timestamp || ""),
    String(nonce || ""), String(bodyHash || "")].join("\n");
}

function verifyDeviceRequestSignature({ publicKeyJwk, method, path, timestamp, nonce, bodyHash = "", signature, now = Date.now() } = {}) {
  const time = Number(timestamp);
  if (!Number.isSafeInteger(time) || Math.abs(now - time) > MAX_CLOCK_SKEW_MS) return false;
  if (typeof nonce !== "string" || !NONCE_PATTERN.test(nonce)) return false;
  if (typeof bodyHash !== "string" || !/^[a-f0-9]{64}$/.test(bodyHash)) return false;
  if (typeof signature !== "string" || !/^[A-Za-z0-9_-]{80,100}$/.test(signature)) return false;
  try {
    const publicKey = crypto.createPublicKey({ key: publicKeyJwk, format: "jwk" });
    const message = canonicalRequest({ method, path, timestamp: time, nonce, bodyHash });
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
    let binding;
    try {
      const result = await pool.query(
        "SELECT device_id,status,public_key_jwk FROM ncc_device_bindings WHERE user_id=$1 LIMIT 1",
        [userId]
      );
      binding = result.rows?.[0] || null;
    } catch {
      return res.status(503).json({ success: false, code: "NCC_DEVICE_PROOF_UNAVAILABLE" });
    }

    // Bootstrap is permitted only while the account has never had a binding.
    // A revoked binding is still a binding and must never downgrade to bearer auth.
    if (!binding && allowUnboundForBootstrap && !deviceId) {
      res.setHeader("Cache-Control", "no-store");
      return next();
    }
    if (!binding || binding.status !== "active" || !/^[0-9a-f-]{36}$/i.test(deviceId) ||
        String(binding.device_id) !== deviceId) {
      return res.status(401).json({ success: false, code: "NCC_DEVICE_PROOF_INVALID" });
    }

    const bodyHash = requestBodyHash(req);
    const valid = verifyDeviceRequestSignature({
      publicKeyJwk: binding.public_key_jwk, method: req.method,
      path: req.originalUrl || req.path, timestamp, nonce, signature, bodyHash, now: clock()
    });
    if (!valid) return res.status(401).json({ success: false, code: "NCC_DEVICE_PROOF_INVALID" });

    const nonceHash = crypto.createHash("sha256").update(nonce, "utf8").digest("hex");
    try {
      const inserted = await pool.query(
        `INSERT INTO ncc_device_request_nonces(user_id,device_id,nonce_hash,expires_at)
         VALUES($1,$2,$3,CURRENT_TIMESTAMP + INTERVAL '10 minutes')
         ON CONFLICT(user_id,device_id,nonce_hash) DO NOTHING RETURNING nonce_hash`,
        [userId, deviceId, nonceHash]
      );
      if (!inserted.rows?.length) {
        return res.status(409).json({ success: false, code: "NCC_DEVICE_REQUEST_REPLAYED" });
      }
    } catch {
      return res.status(503).json({ success: false, code: "NCC_DEVICE_PROOF_UNAVAILABLE" });
    }
    res.setHeader("Cache-Control", "no-store");
    return next();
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


/**
 * Remove expired replay nonces in bounded batches. Invoke from an existing
 * maintenance worker; this module deliberately creates no scheduler.
 */
async function cleanupExpiredNccDeviceNonces(pool, { limit = 500 } = {}) {
  if (!pool || typeof pool.query !== "function") {
    throw new TypeError("A PostgreSQL query interface is required.");
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 5000) {
    throw new RangeError("Cleanup limit must be an integer between 1 and 5000.");
  }
  const result = await pool.query(
    `WITH expired AS (
       SELECT user_id,device_id,nonce_hash
       FROM ncc_device_request_nonces
       WHERE expires_at <= CURRENT_TIMESTAMP
       ORDER BY expires_at
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     DELETE FROM ncc_device_request_nonces n
     USING expired e
     WHERE n.user_id=e.user_id AND n.device_id=e.device_id AND n.nonce_hash=e.nonce_hash
     RETURNING n.nonce_hash`,
    [limit]
  );
  return result.rows?.length || 0;
}

module.exports = {
  createNccDeviceProofMiddleware, ensureNccDeviceProofSchema, cleanupExpiredNccDeviceNonces,
  canonicalRequest, verifyDeviceRequestSignature, MAX_CLOCK_SKEW_MS, requestBodyHash
};
