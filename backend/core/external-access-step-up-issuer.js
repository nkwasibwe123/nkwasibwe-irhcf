"use strict";

const crypto = require("node:crypto");

function createExternalAccessStepUpIssuer({ pool, bcrypt, jwt, secret, checkRateLimit } = {}) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("PostgreSQL pool is required.");
  if (!bcrypt || typeof bcrypt.compare !== "function") throw new TypeError("Password verifier is required.");
  if (!jwt || typeof jwt.sign !== "function") throw new TypeError("JWT signer is required.");
  if (typeof checkRateLimit !== "function") throw new TypeError("Rate-limit function is required.");

  return async function issueExternalAccessStepUp(req, res) {
    try {
      if (!secret) {
        return res.status(503).json({
          success: false, code: "STEP_UP_AUTH_NOT_CONFIGURED",
          error: "Secure re-authentication is not configured."
        });
      }
      const userId = Number(req.user?.id);
      if (!Number.isSafeInteger(userId) || userId < 1) {
        return res.status(401).json({ success: false, code: "AUTH_IDENTITY_INVALID" });
      }
      const rate = checkRateLimit(req, "external-access-step-up", 5);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfter || 60));
        return res.status(429).json({ success: false, code: "STEP_UP_RATE_LIMITED" });
      }
      const password = typeof req.body?.password === "string" ? req.body.password : "";
      if (!password || password.length > 256) {
        return res.status(400).json({
          success: false, code: "STEP_UP_REQUEST_INVALID",
          error: "A valid password is required for re-authentication."
        });
      }
      const result = await pool.query(
        "SELECT password_hash FROM users WHERE id = $1 LIMIT 1",
        [userId]
      );
      const passwordHash = result.rows[0]?.password_hash;
      const valid = typeof passwordHash === "string" && await bcrypt.compare(password, passwordHash);
      if (!valid) {
        return res.status(401).json({
          success: false, code: "STEP_UP_CREDENTIALS_INVALID",
          error: "The password was not accepted. No access was granted."
        });
      }
      const tokenId = crypto.randomUUID();
      const createdAt = new Date();
      const expiresAt = new Date(createdAt.getTime() + 5 * 60 * 1000);
      await pool.query(
        `INSERT INTO external_access_step_up_tokens
          (token_id, user_id, purpose, created_at, expires_at)
         VALUES ($1, $2, 'external_access', $3, $4)`,
        [tokenId, userId, createdAt.toISOString(), expiresAt.toISOString()]
      );
      await pool.query(
        `INSERT INTO audit_events (user_id, action, platform, resource, status, risk, metadata)
         VALUES ($1, 'external_access_step_up_verified', 'irhcf', 'external_access', 'success', 'high', $2::jsonb)`,
        [userId, JSON.stringify({ tokenId, expiresAt: expiresAt.toISOString(), singleUse: true })]
      );
      const stepUpToken = jwt.sign(
        { id: userId, purpose: "external_access", jti: tokenId },
        secret,
        { expiresIn: "5m", issuer: "nkwasibwe-irhcf", audience: "nkwasibwe-irhcf-client" }
      );
      return res.json({
        success: true, stepUpToken, expiresAt: expiresAt.toISOString(),
        singleUse: true, purpose: "external_access"
      });
    } catch {
      return res.status(503).json({
        success: false, code: "STEP_UP_AUTH_UNAVAILABLE",
        error: "Secure re-authentication is temporarily unavailable."
      });
    }
  };
}

module.exports = { createExternalAccessStepUpIssuer };
