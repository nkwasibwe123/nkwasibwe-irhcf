"use strict";
const crypto = require("node:crypto");

function safeEqual(left, right) {
  const a = crypto.createHash("sha256").update(String(left || "")).digest();
  const b = crypto.createHash("sha256").update(String(right || "")).digest();
  return crypto.timingSafeEqual(a, b);
}

function createPlatformOwnerBootstrapHandler({ pool, bcrypt, rounds = 12, bootstrapToken, bootstrapEmail, checkRateLimit } = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") throw new TypeError("PostgreSQL pool is required.");
  if (!bcrypt || typeof bcrypt.compare !== "function" || typeof bcrypt.hash !== "function") throw new TypeError("Password hashing is required.");
  if (typeof checkRateLimit !== "function") throw new TypeError("Rate limiting is required.");

  return async function bootstrapOwner(req, res) {
    const userId = Number(req.user?.id);
    const email = String(req.user?.email || "").trim().toLowerCase();
    const expectedEmail = String(bootstrapEmail || "").trim().toLowerCase();
    const expectedToken = String(bootstrapToken || "");
    if (!Number.isSafeInteger(userId) || userId < 1 || !email) return res.status(401).json({ success: false, code: "AUTH_IDENTITY_INVALID" });
    if (expectedToken.length < 32 || !expectedEmail) return res.status(503).json({ success: false, code: "OWNER_BOOTSTRAP_NOT_CONFIGURED" });
    const rate = checkRateLimit(req, "platform-owner-bootstrap", 3);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfter || 60));
      return res.status(429).json({ success: false, code: "OWNER_BOOTSTRAP_RATE_LIMITED" });
    }
    const supplied = typeof req.body?.bootstrapToken === "string" ? req.body.bootstrapToken : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!supplied || supplied.length > 256 || !password || password.length > 256) return res.status(400).json({ success: false, code: "OWNER_BOOTSTRAP_INPUT_INVALID" });
    if (email !== expectedEmail || !safeEqual(supplied, expectedToken)) return res.status(403).json({ success: false, code: "OWNER_BOOTSTRAP_PROOF_INVALID" });

    let client;
    try {
      const account = await pool.query("SELECT password_hash FROM users WHERE id = $1 AND LOWER(email) = LOWER($2) LIMIT 1", [userId, email]);
      const passwordHash = account.rows[0]?.password_hash;
      if (typeof passwordHash !== "string" || !await bcrypt.compare(password, passwordHash)) return res.status(401).json({ success: false, code: "OWNER_BOOTSTRAP_CREDENTIALS_INVALID" });
      const codes = Array.from({ length: 10 }, () => crypto.randomBytes(20).toString("hex"));
      const hashes = await Promise.all(codes.map(code => bcrypt.hash(code, rounds)));
      client = await pool.connect();
      await client.query("BEGIN");
      const inserted = await client.query(
        `INSERT INTO platform_owners (singleton_key, owner_user_id, created_by)
         VALUES ('primary', $1, $1) ON CONFLICT (singleton_key) DO NOTHING RETURNING owner_user_id`,
        [userId]
      );
      if (!inserted.rows[0]) {
        await client.query("ROLLBACK");
        return res.status(409).json({ success: false, code: "PLATFORM_OWNER_ALREADY_ESTABLISHED" });
      }
      for (const hash of hashes) {
        await client.query("INSERT INTO platform_owner_recovery_codes (owner_user_id, code_hash) VALUES ($1, $2)", [userId, hash]);
      }
      await client.query(
        `INSERT INTO audit_events (user_id, action, platform, resource, status, risk, metadata)
         VALUES ($1, 'platform_owner_bootstrapped', 'irhcf', 'platform_owner', 'success', 'critical', $2::jsonb)`,
        [userId, JSON.stringify({ recoveryCodesIssued: codes.length, bootstrapMethod: "environment-bound-proof" })]
      );
      await client.query("COMMIT");
      return res.status(201).json({ success: true, owner: { userId, isOwner: true }, recoveryCodes: codes });
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return res.status(503).json({ success: false, code: "OWNER_BOOTSTRAP_UNAVAILABLE" });
    } finally {
      if (client) client.release();
    }
  };
}
module.exports = { createPlatformOwnerBootstrapHandler };
