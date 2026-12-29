"use strict";

const crypto = require("node:crypto");

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase().slice(0, 254);
}

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function createPasswordResetService(options = {}) {
  const pool = options.pool;
  const sendEmail = options.sendEmail;
  const hashPassword = options.hashPassword;
  const validatePassword = options.validatePassword;
  const now = typeof options.now === "function" ? options.now : () => new Date();
  const tokenTtlMs = Math.max(5 * 60_000, Math.min(60 * 60_000, Number(options.tokenTtlMs) || 30 * 60_000));

  if (!pool || typeof pool.connect !== "function" || typeof pool.query !== "function") {
    throw new Error("Password reset requires a PostgreSQL pool.");
  }
  if (typeof sendEmail !== "function" || typeof hashPassword !== "function" || typeof validatePassword !== "function") {
    throw new Error("Password reset requires email, password hashing and validation adapters.");
  }

  async function requestReset(emailValue, publicAppUrl) {
    const email = normalizeEmail(emailValue);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { accepted: true };
    }
    const baseUrl = new URL(String(publicAppUrl || ""));
    if (baseUrl.protocol !== "https:" && baseUrl.hostname !== "localhost") {
      throw Object.assign(new Error("Password recovery requires an HTTPS application URL."), { code: "RESET_URL_INVALID" });
    }

    const client = await pool.connect();
    let pendingToken = null;
    let user = null;
    let deliveryAttempted = false;
    let advisoryLockAcquired = false;
    try {
      // Hold a per-account session lock through delivery so a second request
      // cannot invalidate the first link while its email is still in flight.
      await client.query("SELECT pg_advisory_lock(hashtext($1))", ["password-reset:" + email]);
      advisoryLockAcquired = true;
      await client.query("BEGIN");
      const found = await client.query(
        "SELECT id, email FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1 FOR UPDATE",
        [email]
      );
      user = found.rows?.[0] || null;
      if (!user) {
        await client.query("COMMIT");
        return { accepted: true };
      }

      const recent = await client.query(
        "SELECT COUNT(*)::int AS count FROM password_reset_tokens WHERE user_id = $1 AND created_at > CURRENT_TIMESTAMP - INTERVAL '1 hour'",
        [user.id]
      );
      if (Number(recent.rows?.[0]?.count || 0) >= 3) {
        await client.query("COMMIT");
        return { accepted: true };
      }

      const token = crypto.randomBytes(32).toString("hex");
      const tokenHash = hashToken(token);
      const expiresAt = new Date(now().getTime() + tokenTtlMs);
      await client.query(
        "UPDATE password_reset_tokens SET used_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND used_at IS NULL",
        [user.id]
      );
      await client.query(
        "INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)",
        [user.id, tokenHash, expiresAt]
      );
      await client.query("COMMIT");
      pendingToken = tokenHash;

      const resetUrl = new URL("/", baseUrl);
      resetUrl.searchParams.set("resetToken", token);
      deliveryAttempted = true;
      await sendEmail({
        to: user.email,
        resetUrl: resetUrl.toString(),
        expiresAt: expiresAt.toISOString()
      });
      pendingToken = null;
      return { accepted: true };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      if (pendingToken) {
        await pool.query(
          "DELETE FROM password_reset_tokens WHERE token_hash = $1 AND used_at IS NULL",
          [pendingToken]
        ).catch(() => {});
      }
      // Never reveal account existence through a provider delivery failure.
      if (deliveryAttempted) return { accepted: true };
      throw error;
    } finally {
      let releaseError;
      if (advisoryLockAcquired) {
        try {
          await client.query("SELECT pg_advisory_unlock(hashtext($1))", ["password-reset:" + email]);
        } catch (error) {
          // Do not return a connection with a possibly-held session lock to the pool.
          releaseError = error;
        }
      }
      client.release(releaseError);
    }
  }

  async function resetPassword(tokenValue, passwordValue) {
    const token = String(tokenValue || "").trim();
    const password = typeof passwordValue === "string" ? passwordValue : "";
    if (!/^[a-f0-9]{64}$/i.test(token)) {
      throw Object.assign(new Error("The password reset link is invalid or expired."), { code: "RESET_TOKEN_INVALID" });
    }
    const validation = validatePassword(password);
    if (!validation?.valid) {
      throw Object.assign(new Error(validation?.error || "Password does not meet the requirements."), { code: "RESET_PASSWORD_INVALID" });
    }
    const passwordHash = await hashPassword(password);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        "SELECT id, user_id FROM password_reset_tokens WHERE token_hash = $1 AND used_at IS NULL AND expires_at > CURRENT_TIMESTAMP FOR UPDATE",
        [hashToken(token)]
      );
      const reset = result.rows?.[0];
      if (!reset) {
        await client.query("ROLLBACK");
        throw Object.assign(new Error("The password reset link is invalid or expired."), { code: "RESET_TOKEN_INVALID" });
      }
      const changed = await client.query(
        "UPDATE users SET password_hash = $2, token_version = COALESCE(token_version, 0) + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING id",
        [reset.user_id, passwordHash]
      );
      if (!changed.rows?.length) {
        throw Object.assign(new Error("The account could not be updated."), { code: "RESET_ACCOUNT_NOT_FOUND" });
      }
      await client.query(
        "UPDATE password_reset_tokens SET used_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND used_at IS NULL",
        [reset.user_id]
      );
      await client.query("COMMIT");
      return { success: true };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  return Object.freeze({ requestReset, resetPassword });
}

module.exports = { createPasswordResetService, hashToken, normalizeEmail };
