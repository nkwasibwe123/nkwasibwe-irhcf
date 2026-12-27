"use strict";

const crypto = require("node:crypto");

function constantTimeEqual(left, right) {
  const a = crypto.createHash("sha256").update(String(left || ""), "utf8").digest();
  const b = crypto.createHash("sha256").update(String(right || ""), "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

function createPlatformOwnerBootstrapHandler({
  pool, bcrypt, rounds = 12, bootstrapToken, bootstrapEmail, checkRateLimit
} = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new TypeError("PostgreSQL pool is required.");
  }
  if (!bcrypt || typeof bcrypt.compare !== "function" || typeof bcrypt.hash !== "function") throw new TypeError("Password hashing and verification are required.");
  if (typeof checkRateLimit !== "function") throw new TypeError("Rate-limit function is required.");

  return async function bootstrapPlatformOwner(req, res) {
    const userId = Number(req.user?.id);
    const accountEmail = String(req.user?.email || "").trim().toLowerCase();
    const configuredToken = String(bootstrapToken || "");
    const configuredEmail = String(bootstrapEmail || "").trim().toLowerCase();

    if (!Number.isSafeInteger(userId) || userId < 1 || !accountEmail) {
      return res.status(401).json({ success: false, code: "AUTH_IDENTITY_INVALID" });
    }
    if (req.user?.is_owner === true) {
      return res.status(409).json({ success: false, code: "PLATFORM_OWNER_ALREADY_ESTABLISHED" });
    }
    if (configuredToken.length < 32 || !configuredEmail) {
      return res.status(503).json({
        success: false, code: "OWNER_BOOTSTRAP_NOT_CONFIGURED",
        error: "Owner bootstrap is not configured. No account was promoted."
      });
    }

    const rate = checkRateLimit(req, "platform-owner-bootstrap", 3);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfter || 60));
      return res.status(429).json({ success: false, code: "OWNER_BOOTSTRAP_RATE_LIMITED" });
    }

    const suppliedToken = typeof req.body?.bootstrapToken === "string" ? req.body.bootstrapToken : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (suppliedToken.length > 256 || password.length > 256 || !suppliedToken || !password) {
      return res.status(400).json({ success: false, code: "OWNER_BOOTSTRAP_INPUT_INVALID" });
    }
    if (accountEmail !== configuredEmail || !constantTimeEqual(suppliedToken, configuredToken)) {
      return res.status(403).json({
        success: false, code: "OWNER_BOOTSTRAP_PROOF_INVALID",
        error: "The owner bootstrap proof was not accepted."
      });
    }

    try {
      const credential = await pool.query(
        "SELECT password_hash FROM users WHERE id = $1 AND LOWER(email) = LOWER($2) LIMIT 1",
        [userId, accountEmail]
      );
      const passwordHash = credential.rows[0]?.password_hash;
      const validPassword = typeof passwordHash === "string" && await bcrypt.compare(password, passwordHash);
      if (!validPassword) {
        return res.status(401).json({
          success: false, code: "OWNER_BOOTSTRAP_CREDENTIALS_INVALID",
          error: "The current account password was not accepted."
        });
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const inserted = await client.query(
          `INSERT INTO platform_owners (singleton_key, owner_user_id, created_by)
           VALUES ('primary', $1, $1)
           ON CONFLICT (singleton_key) DO NOTHING
           RETURNING owner_user_id, created_at`,
          [userId]
        );
        if (!inserted.rows[0]) {
          await client.query("ROLLBACK");
          return res.status(409).json({
            success: false, code: "PLATFORM_OWNER_ALREADY_ESTABLISHED",
            error: "A platform owner has already been established."
          });
        }
        const recoveryCodes = Array.from({ length: 10 }, () => crypto.randomBytes(20).toString("hex"));
        for (const code of recoveryCodes) {
          const codeHash = await bcrypt.hash(code, rounds);
          await client.query(
            `INSERT INTO platform_owner_recovery_codes (owner_user_id, code_hash)
             VALUES ($1, $2)`,
            [userId, codeHash]
          );
        }
        await client.query(
          `INSERT INTO audit_events (user_id, action, platform, resource, status, risk, metadata)
           VALUES ($1, 'platform_owner_bootstrapped', 'irhcf', 'platform_owner', 'success', 'critical', $2::jsonb)`,
          [userId, JSON.stringify({ ownerUserId: userId, bootstrapMethod: "environment-bound-one-time-proof", recoveryCodesIssued: recoveryCodes.length })]
        );
        await client.query("COMMIT");
        return res.status(201).json({
          success: true,
          owner: {
            userId,
            isOwner: true,
            createdAt: new Date(inserted.rows[0].created_at).toISOString()
          },
          recoveryCodes
        });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch {}
        throw error;
      } finally {
        client.release();
      }
    } catch {
      return res.status(503).json({
        success: false, code: "OWNER_BOOTSTRAP_UNAVAILABLE",
        error: "Owner bootstrap could not be completed. No privilege change was confirmed."
      });
    }
  };
}

module.exports = { createPlatformOwnerBootstrapHandler };
