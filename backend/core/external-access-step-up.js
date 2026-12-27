"use strict";

function createExternalAccessStepUpMiddleware({ pool, jwt, secret } = {}) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("PostgreSQL pool is required.");
  if (!jwt || typeof jwt.verify !== "function") throw new TypeError("JWT verifier is required.");
  if (typeof secret !== "string" || !secret) throw new TypeError("JWT secret is required.");

  return async function requireExternalAccessStepUp(req, res, next) {
    const token = String(req.get?.("x-irhcf-step-up") || req.headers?.["x-irhcf-step-up"] || "").trim();
    if (!token || !Number.isSafeInteger(Number(req.user?.id)) || Number(req.user.id) < 1) {
      return res.status(403).json({
        success: false, code: "FRESH_OWNER_AUTHENTICATION_REQUIRED",
        error: "Fresh owner re-authentication is required."
      });
    }
    let claims;
    try {
      claims = jwt.verify(token, secret, {
        issuer: "nkwasibwe-irhcf",
        audience: "nkwasibwe-irhcf-client"
      });
    } catch {
      return res.status(403).json({
        success: false, code: "STEP_UP_TOKEN_INVALID",
        error: "Fresh owner re-authentication is invalid or expired."
      });
    }
    const userId = Number(req.user.id);
    if (Number(claims?.id) !== userId || claims?.purpose !== "external_access" ||
        typeof claims?.jti !== "string" || !/^[0-9a-f-]{36}$/i.test(claims.jti)) {
      return res.status(403).json({
        success: false, code: "STEP_UP_TOKEN_SCOPE_MISMATCH",
        error: "The re-authentication proof does not match this account or action."
      });
    }
    try {
      const consumed = await pool.query(
        `UPDATE external_access_step_up_tokens
            SET consumed_at = CURRENT_TIMESTAMP
          WHERE token_id = $1 AND user_id = $2 AND purpose = 'external_access'
            AND consumed_at IS NULL AND expires_at > CURRENT_TIMESTAMP
            AND created_at > CURRENT_TIMESTAMP - INTERVAL '5 minutes'
          RETURNING token_id`,
        [claims.jti, userId]
      );
      if (!consumed.rows?.length) {
        return res.status(403).json({
          success: false, code: "STEP_UP_TOKEN_ALREADY_USED",
          error: "The re-authentication proof has expired or has already been used."
        });
      }
      req.externalAccessStepUp = Object.freeze({ userId, tokenId: claims.jti });
      return next();
    } catch {
      return res.status(503).json({
        success: false, code: "STEP_UP_VERIFICATION_UNAVAILABLE",
        error: "Secure re-authentication could not be verified. No action was authorized."
      });
    }
  };
}

module.exports = { createExternalAccessStepUpMiddleware };
