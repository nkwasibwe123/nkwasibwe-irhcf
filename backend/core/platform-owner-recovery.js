"use strict";

const crypto = require("node:crypto");

function createPlatformOwnerRecoveryHandler({
  pool, bcrypt, rounds = 12, validatePassword, checkRateLimit
} = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new TypeError("PostgreSQL pool is required.");
  }
  if (!bcrypt || typeof bcrypt.compare !== "function" || typeof bcrypt.hash !== "function") {
    throw new TypeError("Password hashing and verification are required.");
  }
  if (typeof validatePassword !== "function") throw new TypeError("Password policy validator is required.");
  if (typeof checkRateLimit !== "function") throw new TypeError("Rate-limit function is required.");

  return async function recoverPlatformOwner(req, res) {
    const rate = checkRateLimit(req, "platform-owner-recovery", 3);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfter || 60));
      return res.status(429).json({ success: false, code: "OWNER_RECOVERY_RATE_LIMITED" });
    }

    const email = String(req.body?.email || "").trim().toLowerCase();
    const recoveryCode = String(req.body?.recoveryCode || "").trim().toLowerCase();
    const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        !/^[a-f0-9]{40}$/.test(recoveryCode) || !newPassword || newPassword.length > 256) {
      return res.status(400).json({
        success: false, code: "OWNER_RECOVERY_INPUT_INVALID",
        error: "Provide the registered owner email, one unused recovery code and a valid new password."
      });
    }
    const policy = validatePassword(newPassword);
    if (policy?.valid !== true) {
      return res.status(400).json({
        success: false, code: "OWNER_RECOVERY_PASSWORD_POLICY",
        error: "The new password does not meet the account password policy."
      });
    }

    try {
      const ownerResult = await pool.query(
        `SELECT po.owner_user_id
           FROM platform_owners po
           JOIN users u ON u.id = po.owner_user_id
          WHERE po.singleton_key = 'primary' AND LOWER(u.email) = LOWER($1)
          LIMIT 1`,
        [email]
      );
      const ownerUserId = Number(ownerResult.rows[0]?.owner_user_id);
      if (!Number.isSafeInteger(ownerUserId) || ownerUserId < 1) {
        return res.status(401).json({
          success: false, code: "OWNER_RECOVERY_PROOF_INVALID",
          error: "The owner recovery proof was not accepted."
        });
      }

      const codeResult = await pool.query(
        `SELECT id, code_hash
           FROM platform_owner_recovery_codes
          WHERE owner_user_id = $1 AND used_at IS NULL
          ORDER BY id ASC`,
        [ownerUserId]
      );
      let matchedCodeId = null;
      for (const row of codeResult.rows) {
        if (await bcrypt.compare(recoveryCode, row.code_hash)) {
          matchedCodeId = Number(row.id);
        }
      }
      if (!matchedCodeId) {
        return res.status(401).json({
          success: false, code: "OWNER_RECOVERY_PROOF_INVALID",
          error: "The owner recovery proof was not accepted."
        });
      }

      const nextPasswordHash = await bcrypt.hash(newPassword, rounds);
      const nextRecoveryCodes = Array.from({ length: 10 }, () => crypto.randomBytes(20).toString("hex"));
      const nextRecoveryHashes = await Promise.all(nextRecoveryCodes.map(code => bcrypt.hash(code, rounds)));

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const consumed = await client.query(
          `UPDATE platform_owner_recovery_codes
              SET used_at = CURRENT_TIMESTAMP
            WHERE id = $1 AND owner_user_id = $2 AND used_at IS NULL
            RETURNING id`,
          [matchedCodeId, ownerUserId]
        );
        if (!consumed.rows[0]) {
          await client.query("ROLLBACK");
          return res.status(401).json({
            success: false, code: "OWNER_RECOVERY_PROOF_INVALID",
            error: "The owner recovery proof was not accepted."
          });
        }
        await client.query(
          `UPDATE users
              SET password_hash = $1,
                  auth_version = COALESCE(auth_version, 0) + 1,
                  updated_at = CURRENT_TIMESTAMP
            WHERE id = $2`,
          [nextPasswordHash, ownerUserId]
        );
        await client.query(
          `UPDATE platform_owner_recovery_codes
              SET used_at = COALESCE(used_at, CURRENT_TIMESTAMP)
            WHERE owner_user_id = $1 AND used_at IS NULL`,
          [ownerUserId]
        );
        for (const codeHash of nextRecoveryHashes) {
          await client.query(
            `INSERT INTO platform_owner_recovery_codes (owner_user_id, code_hash)
             VALUES ($1, $2)`,
            [ownerUserId, codeHash]
          );
        }
        await client.query(
          `INSERT INTO audit_events (user_id, action, platform, resource, status, risk, metadata)
           VALUES ($1, 'platform_owner_recovered', 'irhcf', 'platform_owner', 'success', 'critical', $2::jsonb)`,
          [ownerUserId, JSON.stringify({
            passwordChanged: true, previousSessionsRevoked: true,
            recoveryCodesRotated: nextRecoveryCodes.length
          })]
        );
        await client.query("COMMIT");
        return res.json({
          success: true,
          message: "Owner password reset. All existing sessions were revoked. Save the new recovery codes now.",
          sessionsRevoked: true,
          recoveryCodes: nextRecoveryCodes
        });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch {}
        throw error;
      } finally {
        client.release();
      }
    } catch {
      return res.status(503).json({
        success: false, code: "OWNER_RECOVERY_UNAVAILABLE",
        error: "Owner recovery could not be completed. No password change was confirmed."
      });
    }
  };
}


function createPlatformOwnerRecoveryCodesIssuer({
  pool, bcrypt, rounds = 12, checkRateLimit
} = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new TypeError("PostgreSQL pool is required.");
  }
  if (!bcrypt || typeof bcrypt.compare !== "function" || typeof bcrypt.hash !== "function") {
    throw new TypeError("Password hashing and verification are required.");
  }
  if (typeof checkRateLimit !== "function") throw new TypeError("Rate-limit function is required.");

  return async function issuePlatformOwnerRecoveryCodes(req, res) {
    const userId = Number(req.user?.id);
    if (!Number.isSafeInteger(userId) || userId < 1 || req.user?.is_owner !== true) {
      return res.status(403).json({
        success: false, code: "PLATFORM_OWNER_REQUIRED",
        error: "Only the verified platform owner can rotate recovery codes."
      });
    }
    const rate = checkRateLimit(req, "platform-owner-recovery-codes", 3);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfter || 60));
      return res.status(429).json({ success: false, code: "OWNER_RECOVERY_CODES_RATE_LIMITED" });
    }
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!password || password.length > 256 || req.body?.confirmRotation !== true) {
      return res.status(400).json({
        success: false, code: "OWNER_RECOVERY_CODES_CONFIRMATION_REQUIRED",
        error: "Confirm recovery-code rotation and enter the current account password."
      });
    }
    try {
      const credential = await pool.query(
        "SELECT password_hash FROM users WHERE id = $1 LIMIT 1",
        [userId]
      );
      if (typeof credential.rows[0]?.password_hash !== "string" ||
          !await bcrypt.compare(password, credential.rows[0].password_hash)) {
        return res.status(401).json({
          success: false, code: "OWNER_RECOVERY_CODES_CREDENTIALS_INVALID",
          error: "The current account password was not accepted."
        });
      }
      const recoveryCodes = Array.from({ length: 10 }, () => crypto.randomBytes(20).toString("hex"));
      const hashes = await Promise.all(recoveryCodes.map(code => bcrypt.hash(code, rounds)));
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `UPDATE platform_owner_recovery_codes
              SET used_at = COALESCE(used_at, CURRENT_TIMESTAMP)
            WHERE owner_user_id = $1 AND used_at IS NULL`,
          [userId]
        );
        for (const codeHash of hashes) {
          await client.query(
            `INSERT INTO platform_owner_recovery_codes (owner_user_id, code_hash)
             VALUES ($1, $2)`,
            [userId, codeHash]
          );
        }
        await client.query(
          `INSERT INTO audit_events (user_id, action, platform, resource, status, risk, metadata)
           VALUES ($1, 'platform_owner_recovery_codes_rotated', 'irhcf', 'platform_owner', 'success', 'critical', $2::jsonb)`,
          [userId, JSON.stringify({ recoveryCodesIssued: recoveryCodes.length, previousCodesInvalidated: true })]
        );
        await client.query("COMMIT");
        return res.json({
          success: true,
          recoveryCodes,
          remainingCodes: recoveryCodes.length,
          message: "Save these codes offline now. They are shown only once."
        });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch {}
        throw error;
      } finally {
        client.release();
      }
    } catch {
      return res.status(503).json({
        success: false, code: "OWNER_RECOVERY_CODES_UNAVAILABLE",
        error: "Recovery codes could not be rotated. No new codes were confirmed."
      });
    }
  };
}

module.exports = { createPlatformOwnerRecoveryHandler, createPlatformOwnerRecoveryCodesIssuer };
