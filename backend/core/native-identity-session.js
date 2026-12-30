"use strict";

const crypto = require("node:crypto");

const TOKEN_BYTES = 32;
const DEFAULT_TTL_SECONDS = 60 * 60 * 24 * 30;
const MAX_TTL_SECONDS = 60 * 60 * 24 * 90;

function tokenDigest(token, key) {
  return crypto.createHmac("sha256", key).update(token, "utf8").digest("hex");
}

function createNativeSessionService({ pool, keyring, clock = () => new Date() } = {}) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("A database query interface is required.");
  if (!keyring || typeof keyring.deriveKey !== "function") throw new TypeError("The native keyring is required.");
  const digestKey = keyring.deriveKey("service-auth");

  async function ensureSchema() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS irhcf_native_sessions (
        id UUID PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash CHAR(64) NOT NULL UNIQUE,
        token_version INTEGER NOT NULL DEFAULT 0,
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_seen_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS idx_irhcf_native_sessions_user_active
        ON irhcf_native_sessions (user_id, expires_at DESC)
        WHERE revoked_at IS NULL;
    `);
  }

  async function issue({ userId, tokenVersion = 0, ttlSeconds = DEFAULT_TTL_SECONDS } = {}) {
    if (!Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) {
      throw new TypeError("A valid userId is required.");
    }
    if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > MAX_TTL_SECONDS) {
      throw new RangeError("Session lifetime must be between 60 seconds and 90 days.");
    }
    if (!Number.isSafeInteger(Number(tokenVersion)) || Number(tokenVersion) < 0) {
      throw new TypeError("tokenVersion must be a non-negative safe integer.");
    }

    const token = crypto.randomBytes(TOKEN_BYTES).toString("base64url");
    const id = crypto.randomUUID();
    const expiresAt = new Date(clock().getTime() + ttlSeconds * 1000);
    await pool.query(
      `INSERT INTO irhcf_native_sessions (id,user_id,token_hash,token_version,expires_at)
       VALUES ($1,$2,$3,$4,$5)`,
      [id, Number(userId), tokenDigest(token, digestKey), Number(tokenVersion), expiresAt]
    );
    return Object.freeze({ id, token, expiresAt: expiresAt.toISOString() });
  }

  async function verify(token) {
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
    const digest = tokenDigest(token, digestKey);
    const result = await pool.query(
      `SELECT s.id,s.user_id,s.token_version,s.expires_at,u.name,u.email,u.token_version AS current_token_version
       FROM irhcf_native_sessions s
       JOIN users u ON u.id=s.user_id
       WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>CURRENT_TIMESTAMP
       LIMIT 1`,
      [digest]
    );
    const row = result.rows?.[0];
    if (!row || Number(row.token_version) !== Number(row.current_token_version)) return null;
    await pool.query("UPDATE irhcf_native_sessions SET last_seen_at=CURRENT_TIMESTAMP WHERE id=$1", [row.id]);
    return Object.freeze({
      sessionId: row.id,
      user: Object.freeze({ id: row.user_id, name: row.name, email: row.email })
    });
  }

  async function revoke(token) {
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return false;
    const result = await pool.query(
      "UPDATE irhcf_native_sessions SET revoked_at=CURRENT_TIMESTAMP WHERE token_hash=$1 AND revoked_at IS NULL RETURNING id",
      [tokenDigest(token, digestKey)]
    );
    return Boolean(result.rows?.length);
  }

  async function revokeAll(userId) {
    if (!Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) {
      throw new TypeError("A valid userId is required.");
    }
    const result = await pool.query(
      "UPDATE irhcf_native_sessions SET revoked_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND revoked_at IS NULL RETURNING id",
      [Number(userId)]
    );
    return result.rows?.length || 0;
  }

  return Object.freeze({ ensureSchema, issue, verify, revoke, revokeAll });
}

module.exports = { createNativeSessionService, DEFAULT_TTL_SECONDS, MAX_TTL_SECONDS };
