"use strict";

const crypto = require("node:crypto");

function createPlatformOwnerRecoveryCodesIssuer({ pool, bcrypt, rounds = 12, checkRateLimit } = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new TypeError("PostgreSQL pool is required.");
  }
  if (!bcrypt || typeof bcrypt.compare !== "function" || typeof bcrypt.hash !== "function") {
    throw new TypeError("Password hashing and verification are required.");
  }
  if (typeof checkRateLimit !== "function") throw new TypeError("Rate-limit function is required.");

  return async function rotateOwnerRecoveryCodes(req, res) {
    const ownerUserId = Number(req.user?.id);
    if (!Number.isSafeInteger(ownerUserId) || ownerUserId < 1 || req.user?.is_owner !== true) {
      return res.status(403).json({ success: false, code: "PLATFORM_OWNER_REQUIRED" });
    }
    const rate = checkRateLimit(req, "platform-owner-recovery-code-rotation", 3);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfter || 60));
      return res.status(429).json({ success: false, code: "OWNER_RECOVERY_ROTATION_RATE_LIMITED" });
    }
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (req.body?.confirmRotation !== true || !password || password.length > 256) {
      return res.status(400).json({ success: false, code: "OWNER_RECOVERY_ROTATION_INPUT_INVALID" });
    }

    try {
      const result = await pool.query(
        "SELECT password_hash FROM users WHERE id = $1 LIMIT 1",
        [ownerUserId]
      );
      const hash = result.rows[0]?.password_hash;
      if (typeof hash !== "string" || !await bcrypt.compare(password, hash)) {
        return res.status(401).json({
          success: false, code: "OWNER_RECOVERY_ROTATION_CREDENTIALS_INVALID",
          error: "The current password was not accepted."
        });
      }
      const codes = Array.from({ length: 10 }, () => crypto.randomBytes(20).toString("hex"));
      const hashes = await Promise.all(codes.map(code => bcrypt.hash(code, rounds)));
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `UPDATE platform_owner_recovery_codes
              SET used_at = COALESCE(used_at, CURRENT_TIMESTAMP)
            WHERE owner_user_id = $1 AND used_at IS NULL`,
          [ownerUserId]
        );
        for (const codeHash of hashes) {
          await client.query(
            `INSERT INTO platform_owner_recovery_codes (owner_user_id, code_hash)
             VALUES ($1, $2)`,
            [ownerUserId, codeHash]
          );
        }
        await client.query(
          `INSERT INTO audit_events (user_id, action, platform, resource, status, risk, metadata)
           VALUES ($1, 'platform_owner_recovery_codes_rotated', 'irhcf', 'platform_owner', 'success', 'high', $2::jsonb)`,
          [ownerUserId, JSON.stringify({ recoveryCodesIssued: codes.length, oldCodesInvalidated: true })]
        );
        await client.query("COMMIT");
        return res.json({ success: true, recoveryCodes: codes, count: codes.length });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch {}
        throw error;
      } finally {
        client.release();
      }
    } catch {
      return res.status(503).json({
        success: false, code: "OWNER_RECOVERY_ROTATION_UNAVAILABLE",
        error: "Recovery-code rotation could not be completed."
      });
    }
  };
}

module.exports = { createPlatformOwnerRecoveryCodesIssuer };
