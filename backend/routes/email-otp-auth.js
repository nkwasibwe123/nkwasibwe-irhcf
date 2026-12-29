"use strict";

const crypto = require("node:crypto");
const express = require("express");

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function hashCode(secret, email, code) {
  return crypto.createHmac("sha256", secret).update(email + ":" + code).digest("hex");
}

async function ensureEmailOtpSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS email_login_otps (
      id BIGSERIAL PRIMARY KEY,
      email TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_email_login_otps_email_created
      ON email_login_otps (email, created_at DESC);
  `);
}

function createEmailOtpAuthRouter({
  pool, issueToken, safeUser, hashSecret, sendEmail, checkRateLimit
} = {}) {
  if (!pool?.query || !pool?.connect ||
      typeof issueToken !== "function" || typeof safeUser !== "function" ||
      typeof sendEmail !== "function" || typeof checkRateLimit !== "function" ||
      String(hashSecret || "").length < 32) {
    throw new TypeError("Email OTP authentication requires database, cryptography, token, delivery and rate-limit services.");
  }

  const router = express.Router();

  router.post("/email/request-code", async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      return res.status(400).json({ success: false, code: "AUTH_EMAIL_INVALID" });
    }
    const rate = checkRateLimit(req, "email-login-otp", 5);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfter || 60));
      return res.status(429).json({ success: false, code: "AUTH_OTP_RATE_LIMITED" });
    }

    let pendingOtpId = null;
    let client = null;
    let lockAcquired = false;
    let transactionOpen = false;
    try {
      // Keep a session-level lock through delivery so two requests for the
      // same email cannot invalidate a code while its email is still sending.
      client = await pool.connect();
      await client.query("SELECT pg_advisory_lock(hashtext($1))", [email]);
      lockAcquired = true;

      await client.query("BEGIN");
      transactionOpen = true;
      const found = await client.query(
        "SELECT id FROM users WHERE LOWER(email)=LOWER($1) LIMIT 1", [email]
      );
      // Do not disclose whether an account exists.
      if (!found.rows.length) {
        await client.query("COMMIT");
        transactionOpen = false;
        return res.status(202).json({
          success: true,
          message: "If an account matches that address, a verification code will be sent."
        });
      }

      const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
      const codeHash = hashCode(hashSecret, email, code);
      await client.query(
        "UPDATE email_login_otps SET consumed_at=CURRENT_TIMESTAMP WHERE email=$1 AND consumed_at IS NULL",
        [email]
      );
      const inserted = await client.query(
        "INSERT INTO email_login_otps (email,code_hash,expires_at) VALUES ($1,$2,CURRENT_TIMESTAMP + INTERVAL '10 minutes') RETURNING id",
        [email, codeHash]
      );
      pendingOtpId = Number(inserted.rows[0]?.id) || null;
      if (!pendingOtpId) {
        throw Object.assign(new Error("Email OTP could not be persisted."), { code: "AUTH_OTP_PERSIST_FAILED" });
      }
      await client.query("COMMIT");
      transactionOpen = false;

      // Delivery remains inside the per-email session lock. A concurrent
      // request waits until this send succeeds or the failed code is consumed.
      await sendEmail({
        to: email,
        code,
        expiresInMinutes: 10
      });
      return res.status(202).json({
        success: true,
        message: "If an account matches that address, a verification code will be sent."
      });
    } catch (error) {
      if (client && transactionOpen) {
        try { await client.query("ROLLBACK"); } catch {}
      }
      if (client && pendingOtpId) {
        await client.query(
          "UPDATE email_login_otps SET consumed_at=CURRENT_TIMESTAMP WHERE id=$1 AND consumed_at IS NULL",
          [pendingOtpId]
        ).catch(() => {});
      }
      console.error("[AUTH] Email OTP delivery failed:", { code: error?.code || "OTP_DELIVERY_FAILED" });
      // Match the unknown-account response so delivery failures cannot reveal
      // whether the submitted address belongs to an account.
      return res.status(202).json({
        success: true,
        message: "If an account matches that address, a verification code will be sent."
      });
    } finally {
      if (client) {
        // A failed unlock leaves a session-level lock attached to this
        // PostgreSQL connection. Destroy that connection instead of returning
        // it to the pool, where it could block later requests indefinitely.
        let releaseError;
        if (lockAcquired) {
          try {
            await client.query("SELECT pg_advisory_unlock(hashtext($1))", [email]);
          } catch (error) {
            releaseError = error;
          }
        }
        client.release(releaseError);
      }
    }
  });

  router.post("/email/verify-code", async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const code = String(req.body?.code || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ success: false, code: "AUTH_OTP_INPUT_INVALID" });
    }
    const rate = checkRateLimit(req, "email-login-otp-verify", 10);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfter || 60));
      return res.status(429).json({ success: false, code: "AUTH_OTP_RATE_LIMITED" });
    }

    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const selected = await client.query(
        "SELECT id,code_hash,attempts FROM email_login_otps WHERE email=$1 AND consumed_at IS NULL AND expires_at>CURRENT_TIMESTAMP ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE",
        [email]
      );
      const otp = selected.rows[0];
      const storedHash = Buffer.from(String(otp?.code_hash || ""), "hex");
      const suppliedHash = Buffer.from(hashCode(hashSecret, email, code), "hex");
      const codeMatches = storedHash.length === suppliedHash.length &&
        crypto.timingSafeEqual(storedHash, suppliedHash);
      if (!otp || Number(otp.attempts) >= 5 || !codeMatches) {
        if (otp) {
          await client.query(
            "UPDATE email_login_otps SET attempts=attempts+1, consumed_at=CASE WHEN attempts+1>=5 THEN CURRENT_TIMESTAMP ELSE consumed_at END WHERE id=$1",
            [otp.id]
          );
        }
        await client.query("COMMIT");
        return res.status(401).json({ success: false, code: "AUTH_OTP_INVALID_OR_EXPIRED" });
      }

      const account = await client.query(
        "SELECT id,name,email,created_at,updated_at,token_version FROM users WHERE LOWER(email)=LOWER($1) LIMIT 1",
        [email]
      );
      if (!account.rows[0]) {
        await client.query("UPDATE email_login_otps SET consumed_at=CURRENT_TIMESTAMP WHERE id=$1", [otp.id]);
        await client.query("COMMIT");
        return res.status(401).json({ success: false, code: "AUTH_OTP_INVALID_OR_EXPIRED" });
      }
      await client.query("UPDATE email_login_otps SET consumed_at=CURRENT_TIMESTAMP WHERE id=$1", [otp.id]);
      await client.query("COMMIT");
      const user = account.rows[0];
      return res.json({
        success: true,
        message: "Email verification successful.",
        token: issueToken(user),
        user: safeUser(user)
      });
    } catch (error) {
      try { if (client) await client.query("ROLLBACK"); } catch {}
      console.error("[AUTH] Email OTP verification failed:", { code: error?.code || "OTP_VERIFY_FAILED" });
      return res.status(503).json({ success: false, code: "AUTH_OTP_VERIFY_UNAVAILABLE" });
    } finally {
      if (client) client.release();
    }
  });

  return router;
}

module.exports = { createEmailOtpAuthRouter, ensureEmailOtpSchema };
