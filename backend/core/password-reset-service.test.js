"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createPasswordResetService, hashToken } = require("./password-reset-service");

function makePool(options = {}) {
  const state = { user: Object.prototype.hasOwnProperty.call(options, "user") ? options.user : { id: 7, email: "person@example.com" }, token: null, used: false, tokenVersion: 0, queries: [] };
  const client = {
    async query(sql, params = []) {
      state.queries.push({ sql, params });
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
      if (sql.includes("SELECT id, email FROM users")) return { rows: state.user ? [state.user] : [] };
      if (sql.includes("SELECT COUNT(*)")) return { rows: [{ count: 0 }] };
      if (sql.includes("UPDATE password_reset_tokens SET used_at")) { state.used = true; return { rows: [] }; }
      if (sql.includes("INSERT INTO password_reset_tokens")) { state.token = { user_id: params[0], token_hash: params[1], expires_at: params[2] }; return { rows: [] }; }
      if (sql.includes("SELECT id, user_id FROM password_reset_tokens")) return { rows: state.token && !state.used && state.token.token_hash === params[0] ? [{ id: 1, user_id: state.token.user_id }] : [] };
      if (sql.includes("UPDATE users SET password_hash")) { state.tokenVersion += 1; return { rows: [{ id: params[0] }] }; }
      if (sql.includes("DELETE FROM password_reset_tokens")) { state.token = null; return { rows: [] }; }
      return { rows: [] };
    },
    release(error) { state.releaseError = error || null; }
  };
  return { state, async connect() { return client; }, async query(sql, params = []) { return client.query(sql, params); } };
}

test("requestReset never reveals whether an email exists", async () => {
  const pool = makePool({ user: null });
  let sent = 0;
  const service = createPasswordResetService({ pool, sendEmail: async () => { sent += 1; }, hashPassword: async x => x, validatePassword: () => ({ valid: true }) });
  assert.deepEqual(await service.requestReset("missing@example.com", "https://example.com"), { accepted: true });
  assert.equal(sent, 0);
});

test("requestReset stores only a hash and sends the one-time link", async () => {
  const pool = makePool();
  let message;
  const service = createPasswordResetService({ pool, sendEmail: async value => { message = value; }, hashPassword: async x => x, validatePassword: () => ({ valid: true }), now: () => new Date("2026-01-01T00:00:00Z") });
  assert.deepEqual(await service.requestReset("PERSON@example.com", "https://example.com"), { accepted: true });
  const token = new URL(message.resetUrl).searchParams.get("resetToken");
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal(pool.state.token.token_hash, hashToken(token));
  assert.notEqual(pool.state.token.token_hash, token);
  assert.equal(message.to, "person@example.com");
});

test("resetPassword consumes a token and increments token_version", async () => {
  const pool = makePool();
  const token = crypto.randomBytes(32).toString("hex");
  pool.state.token = { user_id: 7, token_hash: hashToken(token) };
  let hashed;
  const service = createPasswordResetService({ pool, sendEmail: async () => {}, hashPassword: async x => { hashed = "hash:" + x; return hashed; }, validatePassword: () => ({ valid: true }) });
  assert.deepEqual(await service.resetPassword(token, "A-strong-password-123"), { success: true });
  assert.equal(pool.state.tokenVersion, 1);
  assert.equal(pool.state.used, true);
  assert.ok(pool.state.queries.some(x => x.sql.includes("UPDATE users SET password_hash") && x.params[1] === hashed));
});

test("resetPassword rejects malformed tokens and invalid passwords", async () => {
  const pool = makePool();
  const service = createPasswordResetService({ pool, sendEmail: async () => {}, hashPassword: async x => x, validatePassword: () => ({ valid: false, error: "Too weak" }) });
  await assert.rejects(() => service.resetPassword("not-a-token", "x"), { code: "RESET_TOKEN_INVALID" });
  await assert.rejects(() => service.resetPassword("a".repeat(64), "x"), { code: "RESET_PASSWORD_INVALID" });
});


test("requestReset holds a per-account advisory lock through email delivery", async () => {
  const pool = makePool();
  let deliverySawLock = false;
  const service = createPasswordResetService({
    pool,
    sendEmail: async () => {
      deliverySawLock = pool.state.queries.some(item => item.sql.includes("pg_advisory_lock"));
      assert.equal(deliverySawLock, true);
    },
    hashPassword: async x => x,
    validatePassword: () => ({ valid: true })
  });
  assert.deepEqual(await service.requestReset("person@example.com", "https://example.com"), { accepted: true });
  const lockIndex = pool.state.queries.findIndex(item => item.sql.includes("pg_advisory_lock"));
  const unlockIndex = pool.state.queries.findIndex(item => item.sql.includes("pg_advisory_unlock"));
  assert.ok(lockIndex >= 0);
  assert.ok(unlockIndex > lockIndex);
  assert.equal(deliverySawLock, true);
});

test("requestReset hides email delivery failures and removes the unusable reset token", async () => {
  const pool = makePool();
  const service = createPasswordResetService({
    pool,
    sendEmail: async () => { throw new Error("provider rejected delivery"); },
    hashPassword: async x => x,
    validatePassword: () => ({ valid: true })
  });
  assert.deepEqual(await service.requestReset("person@example.com", "https://example.com"), { accepted: true });
  assert.equal(pool.state.token, null);
  assert.ok(pool.state.queries.some(item => item.sql.includes("DELETE FROM password_reset_tokens")));
});


test("requestReset discards a connection when advisory unlock fails", async () => {
  const pool = makePool();
  const originalConnect = pool.connect;
  pool.connect = async () => {
    const client = await originalConnect();
    const query = client.query.bind(client);
    client.query = async (sql, params) => {
      if (sql.includes("pg_advisory_unlock")) throw new Error("unlock failed");
      return query(sql, params);
    };
    return client;
  };
  const service = createPasswordResetService({
    pool,
    sendEmail: async () => {},
    hashPassword: async x => x,
    validatePassword: () => ({ valid: true })
  });
  assert.deepEqual(await service.requestReset("person@example.com", "https://example.com"), { accepted: true });
  assert.match(pool.state.releaseError?.message || "", /unlock failed/);
});
