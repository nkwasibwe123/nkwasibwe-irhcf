"use strict";

const crypto = require("node:crypto");
const express = require("express");

function constantTimeEqual(left, right) {
  const a = crypto.createHash("sha256").update(String(left || ""), "utf8").digest();
  const b = crypto.createHash("sha256").update(String(right || ""), "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

function createPlatformOwnerSecurityRouter({
  pool, bcrypt, authenticateToken, checkRateLimit, validatePassword,
  bootstrapToken, bootstrapEmail, rounds = 12
} = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new TypeError("PostgreSQL pool is required");
  }
  if (!bcrypt || typeof bcrypt.compare !== "function" || typeof bcrypt.hash !== "function") {
    throw new TypeError("Password hashing and verification are required");
  }
  if (typeof authenticateToken !== "function" || typeof checkRateLimit !== "function" ||
      typeof validatePassword !== "function") {
    throw new TypeError("Authentication, rate limiting and password policy are required");
  }

  const router = express.Router();

  router.get("/status", authenticateToken, async (req, res) => {
    try {
      const result = await pool.query(
        "SELECT owner_user_id, created_at FROM platform_owners WHERE singleton_key='primary' LIMIT 1"
      );
      const owner = result.rows[0] || null;
      return res.json({
        success: true,
        ownerConfigured: Boolean(owner),
        isOwner: Boolean(owner && Number(owner.owner_user_id) === Number(req.user?.id)),
        ownerSince: owner?.created_at ? new Date(owner.created_at).toISOString() : null
      });
    } catch {
      return res.status(503).json({ success: false, code: "OWNER_STATUS_UNAVAILABLE" });
    }
  });

  router.post("/bootstrap", authenticateToken, async (req, res) => {
    const rate = checkRateLimit(req, "platform-owner-bootstrap", 3);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfter || 60));
      return res.status(429).json({ success: false, code: "OWNER_BOOTSTRAP_RATE_LIMITED" });
    }
    const userId = Number(req.user?.id);
    const email = String(req.user?.email || "").trim().toLowerCase();
    const configuredEmail = String(bootstrapEmail || "").trim().toLowerCase();
    const secret = String(bootstrapToken || "");
    const supplied = typeof req.body?.bootstrapToken === "string" ? req.body.bootstrapToken : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!Number.isSafeInteger(userId) || userId < 1 || !email ||
        secret.length < 32 || !configuredEmail) {
      return res.status(503).json({ success: false, code: "OWNER_BOOTSTRAP_NOT_CONFIGURED" });
    }
    if (email !== configuredEmail || !supplied || supplied.length > 256 ||
        !constantTimeEqual(supplied, secret) || !password || password.length > 256) {
      return res.status(403).json({ success: false, code: "OWNER_BOOTSTRAP_PROOF_INVALID" });
    }
    try {
      const credential = await pool.query(
        "SELECT password_hash FROM users WHERE id=$1 AND LOWER(email)=LOWER($2) LIMIT 1",
        [userId, email]
      );
      if (!credential.rows[0]?.password_hash ||
          !await bcrypt.compare(password, credential.rows[0].password_hash)) {
        return res.status(401).json({ success: false, code: "OWNER_BOOTSTRAP_CREDENTIALS_INVALID" });
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const inserted = await client.query(
          "INSERT INTO platform_owners (singleton_key, owner_user_id, created_by) VALUES ('primary',$1,$1) ON CONFLICT (singleton_key) DO NOTHING RETURNING owner_user_id, created_at",
          [userId]
        );
        if (!inserted.rows[0]) {
          await client.query("ROLLBACK");
          return res.status(409).json({ success: false, code: "PLATFORM_OWNER_ALREADY_ESTABLISHED" });
        }
        const codes = Array.from({ length: 10 }, () => crypto.randomBytes(20).toString("hex"));
        for (const code of codes) {
          await client.query(
            "INSERT INTO platform_owner_recovery_codes (owner_user_id, code_hash) VALUES ($1,$2)",
            [userId, await bcrypt.hash(code, rounds)]
          );
        }
        await client.query(
          "INSERT INTO audit_events (user_id,action,platform,resource,status,risk,metadata) VALUES ($1,'platform_owner_bootstrapped','irhcf','platform_owner','success','critical',$2::jsonb)",
          [userId, JSON.stringify({ recoveryCodesIssued: codes.length })]
        );
        await client.query("COMMIT");
        return res.status(201).json({
          success: true,
          owner: { userId, isOwner: true, createdAt: new Date(inserted.rows[0].created_at).toISOString() },
          recoveryCodes: codes
        });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch {}
        throw error;
      } finally {
        client.release();
      }
    } catch {
      return res.status(503).json({ success: false, code: "OWNER_BOOTSTRAP_UNAVAILABLE" });
    }
  });

  router.post("/recover", async (req, res) => {
    const rate = checkRateLimit(req, "platform-owner-recovery", 3);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfter || 60));
      return res.status(429).json({ success: false, code: "OWNER_RECOVERY_RATE_LIMITED" });
    }
    const email = String(req.body?.email || "").trim().toLowerCase();
    const code = String(req.body?.recoveryCode || "").trim().toLowerCase();
    const password = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 ||
        !/^[a-f0-9]{40}$/.test(code) || !password || password.length > 256) {
      return res.status(400).json({ success: false, code: "OWNER_RECOVERY_INPUT_INVALID" });
    }
    if (validatePassword(password)?.valid !== true) {
      return res.status(400).json({ success: false, code: "OWNER_RECOVERY_PASSWORD_POLICY" });
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const owner = await client.query(
        "SELECT po.owner_user_id FROM platform_owners po JOIN users u ON u.id=po.owner_user_id WHERE po.singleton_key='primary' AND LOWER(u.email)=LOWER($1) FOR UPDATE OF po",
        [email]
      );
      const ownerId = Number(owner.rows[0]?.owner_user_id);
      if (!Number.isSafeInteger(ownerId) || ownerId < 1) {
        await client.query("ROLLBACK");
        return res.status(401).json({ success: false, code: "OWNER_RECOVERY_PROOF_INVALID" });
      }
      const available = await client.query(
        "SELECT id, code_hash FROM platform_owner_recovery_codes WHERE owner_user_id=$1 AND used_at IS NULL ORDER BY id FOR UPDATE",
        [ownerId]
      );
      let matchedId = null;
      for (const row of available.rows) {
        if (await bcrypt.compare(code, row.code_hash)) matchedId = Number(row.id);
      }
      if (!matchedId) {
        await client.query("ROLLBACK");
        return res.status(401).json({ success: false, code: "OWNER_RECOVERY_PROOF_INVALID" });
      }
      const nextCodes = Array.from({ length: 10 }, () => crypto.randomBytes(20).toString("hex"));
      const nextPasswordHash = await bcrypt.hash(password, rounds);
      const nextHashes = await Promise.all(nextCodes.map(value => bcrypt.hash(value, rounds)));
      await client.query(
        "UPDATE platform_owner_recovery_codes SET used_at=CURRENT_TIMESTAMP WHERE owner_user_id=$1 AND used_at IS NULL",
        [ownerId]
      );
      await client.query(
        "UPDATE users SET password_hash=$1, token_version=COALESCE(token_version,0)+1, updated_at=CURRENT_TIMESTAMP WHERE id=$2",
        [nextPasswordHash, ownerId]
      );
      for (const hash of nextHashes) {
        await client.query(
          "INSERT INTO platform_owner_recovery_codes (owner_user_id,code_hash) VALUES ($1,$2)",
          [ownerId, hash]
        );
      }
      await client.query(
        "INSERT INTO audit_events (user_id,action,platform,resource,status,risk,metadata) VALUES ($1,'platform_owner_recovered','irhcf','platform_owner','success','critical',$2::jsonb)",
        [ownerId, JSON.stringify({ passwordChanged: true, sessionsRevoked: true, recoveryCodesRotated: nextCodes.length })]
      );
      await client.query("COMMIT");
      return res.json({
        success: true, sessionsRevoked: true,
        message: "Owner password reset. Save the new recovery codes now.",
        recoveryCodes: nextCodes
      });
    } catch {
      try { await client.query("ROLLBACK"); } catch {}
      return res.status(503).json({ success: false, code: "OWNER_RECOVERY_UNAVAILABLE" });
    } finally {
      client.release();
    }
  });

  router.post("/recovery-codes", authenticateToken, async (req, res) => {
    const rate = checkRateLimit(req, "platform-owner-recovery-code-rotation", 3);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfter || 60));
      return res.status(429).json({ success: false, code: "OWNER_RECOVERY_ROTATION_RATE_LIMITED" });
    }
    const ownerId = Number(req.user?.id);
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!Number.isSafeInteger(ownerId) || ownerId < 1 || req.body?.confirmRotation !== true ||
        !password || password.length > 256) {
      return res.status(400).json({ success: false, code: "OWNER_RECOVERY_ROTATION_INPUT_INVALID" });
    }
    try {
      const owner = await pool.query(
        "SELECT po.owner_user_id,u.password_hash FROM platform_owners po JOIN users u ON u.id=po.owner_user_id WHERE po.singleton_key='primary' AND po.owner_user_id=$1",
        [ownerId]
      );
      if (!owner.rows[0] || !await bcrypt.compare(password, owner.rows[0].password_hash)) {
        return res.status(403).json({ success: false, code: "PLATFORM_OWNER_REQUIRED" });
      }
      const codes = Array.from({ length: 10 }, () => crypto.randomBytes(20).toString("hex"));
      const hashes = await Promise.all(codes.map(value => bcrypt.hash(value, rounds)));
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          "UPDATE platform_owner_recovery_codes SET used_at=COALESCE(used_at,CURRENT_TIMESTAMP) WHERE owner_user_id=$1 AND used_at IS NULL",
          [ownerId]
        );
        for (const hash of hashes) {
          await client.query(
            "INSERT INTO platform_owner_recovery_codes (owner_user_id,code_hash) VALUES ($1,$2)",
            [ownerId, hash]
          );
        }
        await client.query(
          "INSERT INTO audit_events (user_id,action,platform,resource,status,risk,metadata) VALUES ($1,'platform_owner_recovery_codes_rotated','irhcf','platform_owner','success','high',$2::jsonb)",
          [ownerId, JSON.stringify({ recoveryCodesIssued: codes.length, oldCodesInvalidated: true })]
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
      return res.status(503).json({ success: false, code: "OWNER_RECOVERY_ROTATION_UNAVAILABLE" });
    }
  });

  return router;
}

module.exports = { createPlatformOwnerSecurityRouter };
