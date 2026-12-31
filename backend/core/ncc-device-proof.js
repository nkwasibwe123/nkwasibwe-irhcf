"use strict";

const crypto = require("node:crypto");
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;

function requestBodyHash(req) {
  if (!req || !Buffer.isBuffer(req.rawBody)) {
    throw new TypeError("Exact raw request bytes are required for NCC device proof.");
  }
  return crypto.createHash("sha256").update(req.rawBody).digest("hex");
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
    if (!Number.isSafeInteger(userId) || userId < 1) return res.status(401).json({ success: false, code: "NCC_AUTH_REQUIRED" });
    let binding;
    try {
      const result = await pool.query(
        "SELECT device_id,status,public_key_jwk FROM ncc_device_bindings WHERE user_id=$1 LIMIT 1", [userId]
      );
      binding = result.rows?.[0] || null;
    } catch {
      return res.status(503).json({ success: false, code: "NCC_DEVICE_PROOF_UNAVAILABLE" });
    }
    if (!binding && allowUnboundForBootstrap && !deviceId) {
      res.setHeader("Cache-Control", "no-store");
      return next();
    }
    if (!binding || binding.status !== "active" ||
        !/^[0-9a-f-]{36}$/i.test(deviceId) || String(binding.device_id) !== deviceId) {
      return res.status(401).json({ success: false, code: "NCC_DEVICE_PROOF_INVALID" });
    }
    let bodyHash;
    try {
      bodyHash = requestBodyHash(req);
    } catch {
      return res.status(400).json({ success: false, code: "NCC_RAW_BODY_REQUIRED" });
    }
    if (!verifyDeviceRequestSignature({
      publicKeyJwk: binding.public_key_jwk, method: req.method,
      path: req.originalUrl || req.path, timestamp, nonce, signature, bodyHash, now: clock()
    })) return res.status(401).json({ success: false, code: "NCC_DEVICE_PROOF_INVALID" });
    const nonceHash = crypto.createHash("sha256").update(nonce, "utf8").digest("hex");
    try {
      const inserted = await pool.query(
        `INSERT INTO ncc_device_request_nonces(user_id,device_id,nonce_hash,expires_at)
         VALUES($1,$2,$3,CURRENT_TIMESTAMP + INTERVAL '10 minutes')
         ON CONFLICT(user_id,device_id,nonce_hash) DO NOTHING RETURNING nonce_hash`,
        [userId, deviceId, nonceHash]
      );
      if (!inserted.rows?.length) return res.status(409).json({ success: false, code: "NCC_DEVICE_REQUEST_REPLAYED" });
    } catch {
      return res.status(503).json({ success: false, code: "NCC_DEVICE_PROOF_UNAVAILABLE" });
    }
    res.setHeader("Cache-Control", "no-store");
    return next();
  };
}

async function cleanupExpiredNccDeviceNonces(pool, { limit = 500 } = {}) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("A PostgreSQL query interface is required.");
  const batchSize = limit;
  if (typeof batchSize !== "number" || !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 5000) {
    throw new RangeError("Nonce cleanup limit must be an integer between 1 and 5000.");
  }
  const result = await pool.query(
    `WITH expired AS (
       SELECT user_id, device_id, nonce_hash
       FROM ncc_device_request_nonces
       WHERE expires_at <= CURRENT_TIMESTAMP
       ORDER BY expires_at
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     DELETE FROM ncc_device_request_nonces AS nonce
     USING expired
     WHERE nonce.user_id=expired.user_id
       AND nonce.device_id=expired.device_id
       AND nonce.nonce_hash=expired.nonce_hash
     RETURNING nonce.nonce_hash`,
    [batchSize]
  );
  return result.rowCount ?? result.rows?.length ?? 0;
}

async function cleanupExpiredNccDeviceChallenges(pool, { limit = 500 } = {}) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("A PostgreSQL query interface is required.");
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 5000) {
    throw new RangeError("Challenge cleanup limit must be an integer between 1 and 5000.");
  }
  const result = await pool.query(
    `WITH expired AS (
       SELECT id
       FROM ncc_device_challenges
       WHERE expires_at <= CURRENT_TIMESTAMP OR consumed_at IS NOT NULL
       ORDER BY expires_at
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     DELETE FROM ncc_device_challenges AS challenge
     USING expired
     WHERE challenge.id=expired.id
     RETURNING challenge.id`,
    [limit]
  );
  return result.rowCount ?? result.rows?.length ?? 0;
}

async function ensureNccDeviceProofSchema(pool) {
  if (!pool || typeof pool.query !== "function") {
    throw new TypeError("A PostgreSQL query interface is required.");
  }
  await pool.query(`
    -- Establish the device-binding root before creating dependent proof tables.
    -- One active binding per account is the current supported security model.
    CREATE TABLE IF NOT EXISTS ncc_device_bindings (
      device_id UUID PRIMARY KEY,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      public_key_jwk JSONB NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
      enrolled_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_ncc_device_bindings_status
      ON ncc_device_bindings(status);

    -- Enrollment challenges are short-lived, single-use and bound to one account.
    CREATE TABLE IF NOT EXISTS ncc_device_challenges (
      id UUID PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      challenge_hash CHAR(64) NOT NULL,
      purpose TEXT NOT NULL CHECK (purpose IN ('enroll')),
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_ncc_device_challenges_user_expiry
      ON ncc_device_challenges(user_id,expires_at);
    CREATE INDEX IF NOT EXISTS idx_ncc_device_challenges_expiry
      ON ncc_device_challenges(expires_at);

    -- Request nonces are persisted to prevent replay across server instances.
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
module.exports = { createNccDeviceProofMiddleware, ensureNccDeviceProofSchema, cleanupExpiredNccDeviceNonces, cleanupExpiredNccDeviceChallenges,
  canonicalRequest, verifyDeviceRequestSignature, requestBodyHash, MAX_CLOCK_SKEW_MS };
