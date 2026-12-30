"use strict";

const crypto = require("node:crypto");
const CODE_BYTES = 10;
const DEFAULT_CODE_COUNT = 10;
const MAX_CODE_COUNT = 20;

function normalizeCode(value) {
  return String(value || "").replace(/[-\s]/g, "").toUpperCase();
}

function digestCode(code, key) {
  return crypto.createHmac("sha256", key).update(normalizeCode(code), "utf8").digest("hex");
}

function createNativeRecoveryCodeVault({ pool, keyring, clock = () => new Date() } = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new TypeError("A PostgreSQL pool with connect() is required.");
  }
  if (!keyring || typeof keyring.deriveKey !== "function") throw new TypeError("The native keyring is required.");
  const digestKey = keyring.deriveKey("service-auth");

  async function ensureSchema() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS irhcf_recovery_codes (
        id UUID PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        code_digest CHAR(64) NOT NULL UNIQUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        consumed_at TIMESTAMPTZ,
        revoked_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS idx_irhcf_recovery_codes_user_active
        ON irhcf_recovery_codes(user_id, created_at DESC)
        WHERE consumed_at IS NULL AND revoked_at IS NULL;
    `);
  }

  async function issue({ userId, count = DEFAULT_CODE_COUNT } = {}) {
    if (!Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) throw new TypeError("A valid userId is required.");
    if (!Number.isSafeInteger(count) || count < 1 || count > MAX_CODE_COUNT) throw new RangeError("Recovery code count is invalid.");
    const client = await pool.connect();
    const codes = Array.from({ length: count }, () => crypto.randomBytes(CODE_BYTES).toString("hex").toUpperCase());
    try {
      await client.query("BEGIN");
      // Serialize replacement issuance per account so concurrent requests cannot
      // leave two independently generated active code sets.
      await client.query("SELECT pg_advisory_xact_lock($1, $2)", [741924, Number(userId)]);
      await client.query(
        "UPDATE irhcf_recovery_codes SET revoked_at=$2 WHERE user_id=$1 AND consumed_at IS NULL AND revoked_at IS NULL",
        [Number(userId), clock()]
      );
      for (const code of codes) {
        await client.query(
          "INSERT INTO irhcf_recovery_codes(id,user_id,code_digest) VALUES($1,$2,$3)",
          [crypto.randomUUID(), Number(userId), digestCode(code, digestKey)]
        );
      }
      await client.query("COMMIT");
      // Plaintext is returned once only and is never persisted or logged.
      return Object.freeze({ codes: Object.freeze(codes), count: codes.length });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }

  async function consumeWithClient(client, { userId, code } = {}) {
    if (!client || typeof client.query !== "function") throw new TypeError("A transaction client is required.");
    if (!Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) throw new TypeError("A valid userId is required.");
    const normalized = normalizeCode(code);
    if (!/^[A-F0-9]{20}$/.test(normalized)) return false;
    const result = await client.query(
      `UPDATE irhcf_recovery_codes
       SET consumed_at=$3
       WHERE user_id=$1 AND code_digest=$2 AND consumed_at IS NULL AND revoked_at IS NULL
       RETURNING id`,
      [Number(userId), digestCode(normalized, digestKey), clock()]
    );
    return Boolean(result.rows?.length);
  }

  async function consume({ userId, code } = {}) {
    return consumeWithClient(pool, { userId, code });
  }

  async function revokeAll(userId) {
    if (!Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) throw new TypeError("A valid userId is required.");
    const result = await pool.query(
      "UPDATE irhcf_recovery_codes SET revoked_at=$2 WHERE user_id=$1 AND consumed_at IS NULL AND revoked_at IS NULL RETURNING id",
      [Number(userId), clock()]
    );
    return result.rows?.length || 0;
  }

  return Object.freeze({ ensureSchema, issue, consume, consumeWithClient, revokeAll });
}

module.exports = { createNativeRecoveryCodeVault, normalizeCode, DEFAULT_CODE_COUNT, MAX_CODE_COUNT };
