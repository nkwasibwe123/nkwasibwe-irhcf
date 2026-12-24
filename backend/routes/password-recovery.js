"use strict";

const crypto = require("node:crypto");
const express = require("express");
const bcrypt = require("bcryptjs");

function createPasswordRecoveryRouter({ pool, jwtSecret, tokenExpiresIn = "7d" }) {
  const router = express.Router();
  let schemaReady = false;
  let schemaPromise = null;

  async function ensureSchema() {
    if (schemaReady) return;
    if (!schemaPromise) {
      schemaPromise = pool.query(`
        CREATE TABLE IF NOT EXISTS password_reset_codes (
          id BIGSERIAL PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          code_hash TEXT NOT NULL,
          expires_at TIMESTAMPTZ NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          consumed_at TIMESTAMPTZ,
          requested_ip TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_password_reset_codes_user_created
          ON password_reset_codes(user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_password_reset_codes_expiry
          ON password_reset_codes(expires_at);
        CREATE TABLE IF NOT EXISTS password_recovery_requests (
          id BIGSERIAL PRIMARY KEY,
          ip_hash TEXT NOT NULL,
          email_hash TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_password_recovery_requests_ip_created
          ON password_recovery_requests(ip_hash, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_password_recovery_requests_email_created
          ON password_recovery_requests(email_hash, created_at DESC);
      `).then(() => { schemaReady = true; }).catch(error => {
        schemaPromise = null;
        throw error;
      });
    }
    await schemaPromise;
  }

  function normalizeEmail(value) {
    return typeof value === "string" ? value.trim().toLowerCase() : "";
  }

  function validEmail(value) {
    return value.length >= 3 && value.length <= 255 &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  }

  function codeDigest(code) {
    return crypto.createHmac("sha256", jwtSecret).update(String(code)).digest("hex");
  }

  function sameDigest(a, b) {
    const left = Buffer.from(String(a), "hex");
    const right = Buffer.from(String(b), "hex");
    return left.length === right.length && crypto.timingSafeEqual(left, right);
  }

  async function sendCode(email, code) {
    const apiKey = process.env.RESEND_API_KEY || "";
    const from = process.env.AUTH_EMAIL_FROM || "";
    if (!apiKey || !from) {
      const error = new Error("Password recovery email is not configured.");
      error.code = "PASSWORD_RECOVERY_EMAIL_NOT_CONFIGURED";
      throw error;
    }

    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + apiKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from,
        to: [email],
        subject: "Nkwasibwe IRHCF password reset code",
        text: "Your Nkwasibwe IRHCF password reset code is " + code +
          ". It expires in 10 minutes. If you did not request this, ignore this email.",
        html: "<p>Your Nkwasibwe IRHCF password reset code is:</p>" +
          '<p style="font-size:28px;font-weight:700;letter-spacing:6px">' + code + "</p>" +
          "<p>This code expires in 10 minutes and can only be used once. If you did not request this, ignore this email.</p>"
      }),
      signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error("Email delivery failed (HTTP " + response.status + "): " + detail.slice(0, 300));
    }
  }

  router.post("/request", async (req, res) => {
    try {
      await ensureSchema();
      const email = normalizeEmail(req.body?.email);
      if (!validEmail(email)) {
        return res.status(400).json({ success: false, error: "Andika email yemewe.", code: "INVALID_EMAIL" });
      }
      if (!jwtSecret) {
        return res.status(503).json({
          success: false,
          error: "Authentication ntiyashyizweho neza kuri server.",
          code: "AUTH_NOT_CONFIGURED"
        });
      }
      if (!process.env.RESEND_API_KEY || !process.env.AUTH_EMAIL_FROM) {
        return res.status(503).json({
          success: false,
          error: "Kohereza email zo kugarura konti ntibirashyirwaho kuri server.",
          code: "PASSWORD_RECOVERY_EMAIL_NOT_CONFIGURED"
        });
      }

      await pool.query("DELETE FROM password_recovery_requests WHERE created_at < NOW() - INTERVAL '1 day'");
      const ip = String(req.ip || "").slice(0, 100);
      const ipHash = crypto.createHash("sha256").update(ip).digest("hex");
      const emailHash = crypto.createHash("sha256").update(email).digest("hex");
      await pool.query(
        "INSERT INTO password_recovery_requests(ip_hash, email_hash) VALUES($1, $2)",
        [ipHash, emailHash]
      );
      const limits = await pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE ip_hash = $1)::int AS ip_count,
           COUNT(*) FILTER (WHERE email_hash = $2)::int AS email_count
         FROM password_recovery_requests
         WHERE created_at > NOW() - INTERVAL '15 minutes'`,
        [ipHash, emailHash]
      );
      if (Number(limits.rows[0]?.ip_count || 0) > 10) {
        return res.status(429).json({ success: false, error: "Ibisabwa byo kugarura konti ni byinshi. Ongera ugerageze nyuma.", code: "RESET_RATE_LIMITED" });
      }
      const userResult = await pool.query(
        "SELECT id, email FROM users WHERE LOWER(email) = $1 LIMIT 1",
        [email]
      );
      // Keep the response identical for existing and unknown accounts.
      if (!userResult.rows.length || Number(limits.rows[0]?.email_count || 0) > 3) {
        return res.json({ success: true, message: "Niba iyi email ifite konti, code yoherejwe kuri yo." });
      }

      const user = userResult.rows[0];
      const recent = await pool.query(
        "SELECT created_at FROM password_reset_codes WHERE user_id = $1 AND created_at > NOW() - INTERVAL '60 seconds' ORDER BY created_at DESC LIMIT 1",
        [user.id]
      );
      if (recent.rows.length) {
        return res.json({ success: true, message: "Niba iyi email ifite konti, code yoherejwe kuri yo." });
      }
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
      await pool.query(
        "UPDATE password_reset_codes SET consumed_at = NOW() WHERE user_id = $1 AND consumed_at IS NULL",
        [user.id]
      );
      await pool.query(
        "INSERT INTO password_reset_codes(user_id, code_hash, expires_at, requested_ip) VALUES($1, $2, NOW() + INTERVAL '10 minutes', $3)",
        [user.id, codeDigest(code), ip]
      );
      try {
        await sendCode(user.email, code);
      } catch (error) {
        await pool.query(
          "UPDATE password_reset_codes SET consumed_at = NOW() WHERE user_id = $1 AND consumed_at IS NULL",
          [user.id]
        );
        console.error("[AUTH_RECOVERY] Email delivery failed:", error.message);
        return res.status(503).json({
          success: false,
          error: "Email ntiyoherejwe. Reba uko email service yashyizweho kuri server.",
          code: "RESET_EMAIL_DELIVERY_FAILED"
        });
      }
      return res.json({ success: true, message: "Niba iyi email ifite konti, code yoherejwe kuri yo." });
    } catch (error) {
      console.error("[AUTH_RECOVERY] Request failed:", error.message);
      return res.status(500).json({ success: false, error: "Ntibyashobotse gusaba code. Ongera ugerageze.", code: "RESET_REQUEST_FAILED" });
    }
  });

  router.post("/confirm", async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!validEmail(email) || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ success: false, error: "Email cyangwa code si byo.", code: "INVALID_RESET_INPUT" });
    }
    if (password.length < 8 || password.length > 256) {
      return res.status(400).json({ success: false, error: "Password nshya igomba kuba hagati y'inyuguti 8 na 256.", code: "INVALID_PASSWORD" });
    }
    if (!jwtSecret) {
      return res.status(503).json({ success: false, error: "Authentication ntiyashyizweho neza kuri server.", code: "AUTH_NOT_CONFIGURED" });
    }

    const client = await pool.connect();
    try {
      await ensureSchema();
      await client.query("BEGIN");
      const found = await client.query(
        `SELECT pr.id AS reset_id, pr.user_id, pr.code_hash, pr.attempts, u.name, u.email
         FROM password_reset_codes pr
         JOIN users u ON u.id = pr.user_id
         WHERE LOWER(u.email) = $1 AND pr.consumed_at IS NULL AND pr.expires_at > NOW()
         ORDER BY pr.created_at DESC
         LIMIT 1 FOR UPDATE OF pr`,
        [email]
      );
      if (!found.rows.length) {
        await client.query("ROLLBACK");
        return res.status(400).json({ success: false, error: "Code ntiyemewe cyangwa yarangiye. Saba indi code.", code: "RESET_CODE_INVALID" });
      }
      const row = found.rows[0];
      if (Number(row.attempts) >= 5) {
        await client.query("UPDATE password_reset_codes SET consumed_at = NOW() WHERE id = $1", [row.reset_id]);
        await client.query("COMMIT");
        return res.status(429).json({ success: false, error: "Warengeje umubare w'igerageza. Saba indi code.", code: "RESET_ATTEMPTS_EXCEEDED" });
      }
      if (!sameDigest(row.code_hash, codeDigest(code))) {
        await client.query("UPDATE password_reset_codes SET attempts = attempts + 1 WHERE id = $1", [row.reset_id]);
        await client.query("COMMIT");
        return res.status(400).json({ success: false, error: "Code wanditse si yo.", code: "RESET_CODE_INVALID" });
      }

      const passwordHash = await bcrypt.hash(password, 12);
      await client.query(
        "UPDATE users SET password_hash = $1, updated_at = NOW(), password_changed_at = NOW() WHERE id = $2",
        [passwordHash, row.user_id]
      );
      await client.query(
        "UPDATE password_reset_codes SET consumed_at = NOW() WHERE user_id = $1 AND consumed_at IS NULL",
        [row.user_id]
      );
      await client.query("COMMIT");
      return res.json({ success: true, message: "Password yahinduwe neza. Injira ukoresheje password nshya." });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("[AUTH_RECOVERY] Confirmation failed:", error.message);
      return res.status(500).json({ success: false, error: "Ntibyashobotse guhindura password.", code: "RESET_CONFIRM_FAILED" });
    } finally {
      client.release();
    }
  });

  return router;
}

module.exports = { createPasswordRecoveryRouter };
