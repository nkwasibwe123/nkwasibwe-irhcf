"use strict";

const crypto = require("node:crypto");

const DEFAULT_COOLDOWN_SECONDS = 24 * 60 * 60;

function validDeviceId(value) {
  return typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value);
}

function normalizePublicJwk(jwk) {
  if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256" ||
      typeof jwk.x !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(jwk.x) ||
      typeof jwk.y !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(jwk.y) ||
      Object.keys(jwk).some(key => !["kty", "crv", "x", "y", "ext", "key_ops"].includes(key))) {
    throw new TypeError("A valid P-256 public JWK is required.");
  }
  return Object.freeze({ kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, ext: true, key_ops: ["verify"] });
}

function verifyReplacementSignature(publicJwk, challenge, signature) {
  if (typeof challenge !== "string" || challenge.length < 32 || challenge.length > 128 ||
      typeof signature !== "string" || !/^[A-Za-z0-9_-]{80,100}$/.test(signature)) return false;
  try {
    const key = crypto.createPublicKey({ key: publicJwk, format: "jwk" });
    return crypto.verify("sha256", Buffer.from(challenge, "utf8"),
      { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
  } catch { return false; }
}

function createNccVerifiedDeviceRecovery({
  pool, recoveryCodeVault, verifyIdentityProof,
  cooldownSeconds = DEFAULT_COOLDOWN_SECONDS, clock = () => new Date()
} = {}) {
  if (!pool || typeof pool.connect !== "function" || typeof pool.query !== "function") {
    throw new TypeError("A PostgreSQL pool is required.");
  }
  if (!recoveryCodeVault || typeof recoveryCodeVault.consumeWithClient !== "function") {
    throw new TypeError("A transaction-aware recovery code vault is required.");
  }
  if (typeof verifyIdentityProof !== "function") {
    throw new TypeError("A server-side identity proof verifier is required.");
  }
  if (!Number.isSafeInteger(cooldownSeconds) || cooldownSeconds < 3600 || cooldownSeconds > 30 * 86400) {
    throw new RangeError("Recovery cooldown must be between one hour and 30 days.");
  }

  async function ensureSchema() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ncc_device_recovery_requests (
        id UUID PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        replacement_device_id UUID NOT NULL UNIQUE,
        replacement_public_key_jwk JSONB NOT NULL,
        challenge_hash CHAR(64) NOT NULL,
        recover_after TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        completed_at TIMESTAMPTZ,
        cancelled_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_ncc_device_recovery_user_pending
        ON ncc_device_recovery_requests(user_id, created_at DESC)
        WHERE completed_at IS NULL AND cancelled_at IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_ncc_device_recovery_one_pending
        ON ncc_device_recovery_requests(user_id)
        WHERE completed_at IS NULL AND cancelled_at IS NULL;
      CREATE TABLE IF NOT EXISTS ncc_device_recovery_audit (
        id BIGSERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        old_device_id UUID NOT NULL,
        new_device_id UUID NOT NULL,
        recovery_request_id UUID NOT NULL REFERENCES ncc_device_recovery_requests(id),
        recovered_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);
  }

  async function begin({ userId, replacementDeviceId, publicKeyJwk } = {}) {
    const uid = Number(userId);
    if (!Number.isSafeInteger(uid) || uid < 1 || !validDeviceId(replacementDeviceId)) {
      throw new TypeError("Valid user and replacement device identifiers are required.");
    }
    const publicKey = normalizePublicJwk(publicKeyJwk);
    const requestId = crypto.randomUUID();
    const challenge = crypto.randomBytes(32).toString("base64url");
    const challengeHash = crypto.createHash("sha256").update(challenge).digest("hex");
    const recoverAfter = new Date(clock().getTime() + cooldownSeconds * 1000);
    const expiresAt = new Date(recoverAfter.getTime() + 7 * 86400000);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock($1, $2)", [741923, uid]);
      const current = await client.query(
        "SELECT device_id,status FROM ncc_device_bindings WHERE user_id=$1 LIMIT 1", [uid]
      );
      if (!current.rows[0] || !["active", "revoked"].includes(current.rows[0].status)) {
        throw Object.assign(new Error("No recoverable NCC device binding exists."), { code: "NCC_DEVICE_NOT_RECOVERABLE" });
      }
      if (String(current.rows[0].device_id) === replacementDeviceId) {
        throw Object.assign(new Error("Replacement must be a different device."), { code: "NCC_REPLACEMENT_DEVICE_MUST_DIFFER" });
      }
      await client.query(
        "UPDATE ncc_device_recovery_requests SET cancelled_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND completed_at IS NULL AND cancelled_at IS NULL",
        [uid]
      );
      await client.query(
        `INSERT INTO ncc_device_recovery_requests
         (id,user_id,replacement_device_id,replacement_public_key_jwk,challenge_hash,recover_after,expires_at)
         VALUES($1,$2,$3,$4::jsonb,$5,$6,$7)`,
        [requestId, uid, replacementDeviceId, JSON.stringify(publicKey), challengeHash, recoverAfter, expiresAt]
      );
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
    return Object.freeze({
      requestId, challenge, recoverAfter: recoverAfter.toISOString(),
      expiresAt: expiresAt.toISOString(), cooldownSeconds,
      message: "Keep the old device binding active until verified recovery completes."
    });
  }

  async function complete({
    userId, requestId, challenge, signature, recoveryCode, identityProof
  } = {}) {
    const uid = Number(userId);
    if (!Number.isSafeInteger(uid) || uid < 1 || !validDeviceId(requestId)) {
      throw new TypeError("Valid user and recovery request identifiers are required.");
    }
    const identityOk = await verifyIdentityProof({ userId: uid, recoveryRequestId: requestId, proof: identityProof });
    if (identityOk !== true) {
      throw Object.assign(new Error("Independent identity verification failed."), { code: "NCC_IDENTITY_PROOF_INVALID" });
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const requestResult = await client.query(
        `SELECT * FROM ncc_device_recovery_requests
         WHERE id=$1 AND user_id=$2 AND completed_at IS NULL AND cancelled_at IS NULL
         FOR UPDATE`, [requestId, uid]
      );
      const request = requestResult.rows[0];
      if (!request) throw Object.assign(new Error("Recovery request is unavailable."), { code: "NCC_RECOVERY_REQUEST_INVALID" });
      if (new Date(request.recover_after).getTime() > clock().getTime()) {
        throw Object.assign(new Error("Recovery cooldown has not elapsed."), { code: "NCC_RECOVERY_COOLDOWN_ACTIVE" });
      }
      if (new Date(request.expires_at).getTime() <= clock().getTime()) {
        throw Object.assign(new Error("Recovery request expired."), { code: "NCC_RECOVERY_REQUEST_EXPIRED" });
      }
      const challengeHash = crypto.createHash("sha256").update(String(challenge || "")).digest("hex");
      if (!crypto.timingSafeEqual(Buffer.from(challengeHash, "hex"), Buffer.from(String(request.challenge_hash), "hex")) ||
          !verifyReplacementSignature(request.replacement_public_key_jwk, challenge, signature)) {
        throw Object.assign(new Error("Replacement device proof is invalid."), { code: "NCC_REPLACEMENT_DEVICE_PROOF_INVALID" });
      }
      const bindingResult = await client.query(
        "SELECT device_id,status FROM ncc_device_bindings WHERE user_id=$1 FOR UPDATE", [uid]
      );
      const oldDeviceId = bindingResult.rows[0]?.device_id;
      if (!oldDeviceId || String(oldDeviceId) === String(request.replacement_device_id)) {
        throw Object.assign(new Error("Current device binding is not recoverable."), { code: "NCC_DEVICE_BINDING_CONFLICT" });
      }
      const consumed = await recoveryCodeVault.consumeWithClient(client, { userId: uid, code: recoveryCode });
      if (consumed !== true) {
        throw Object.assign(new Error("Recovery code is invalid, used, or revoked."), { code: "NCC_RECOVERY_CODE_INVALID" });
      }
      await client.query(
        "UPDATE ncc_device_bindings SET status='revoked',revoked_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND device_id=$2",
        [uid, oldDeviceId]
      );
      await client.query(
        `INSERT INTO ncc_device_bindings(user_id,device_id,public_key_jwk,status,enrolled_at,revoked_at)
         VALUES($1,$2,$3::jsonb,'active',CURRENT_TIMESTAMP,NULL)
         ON CONFLICT(user_id) DO UPDATE SET device_id=EXCLUDED.device_id,
           public_key_jwk=EXCLUDED.public_key_jwk,status='active',
           enrolled_at=CURRENT_TIMESTAMP,revoked_at=NULL`,
        [uid, request.replacement_device_id, JSON.stringify(request.replacement_public_key_jwk)]
      );
      await client.query(
        "UPDATE ncc_device_recovery_requests SET completed_at=CURRENT_TIMESTAMP WHERE id=$1", [requestId]
      );
      await client.query(
        "INSERT INTO ncc_device_recovery_audit(user_id,old_device_id,new_device_id,recovery_request_id) VALUES($1,$2,$3,$4)",
        [uid, oldDeviceId, request.replacement_device_id, requestId]
      );
      await client.query("COMMIT");
      return Object.freeze({ success: true, deviceId: request.replacement_device_id, oldDeviceRevoked: true });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }

  return Object.freeze({ ensureSchema, begin, complete });
}

module.exports = {
  createNccVerifiedDeviceRecovery, normalizePublicJwk, verifyReplacementSignature,
  DEFAULT_COOLDOWN_SECONDS
};
