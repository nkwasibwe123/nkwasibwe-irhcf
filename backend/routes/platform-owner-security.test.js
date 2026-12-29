"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPlatformOwnerSecurityRouter } = require("./platform-owner-security");

function response() {
  return {
    statusCode: 200, headers: {}, body: null,
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name] = value; },
    json(body) { this.body = body; return this; }
  };
}

function recoveryFixture({ rate = { allowed: true }, ownerExists = true } = {}) {
  const state = {
    codes: [{ id: 1, code_hash: "stored-hash", used_at: null }],
    passwordUpdated: false,
    inserts: [],
    queries: []
  };
  const pool = {
    async query(sql, values = []) {
      state.queries.push({ sql: String(sql), values });
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql, values = []) {
          const query = String(sql);
          state.queries.push({ sql: query, values });
          if (query === "BEGIN" || query === "COMMIT" || query === "ROLLBACK") return { rows: [] };
          if (query.includes("SELECT po.owner_user_id")) {
            return { rows: ownerExists ? [{ owner_user_id: 7 }] : [] };
          }
          if (query.includes("SELECT id, code_hash")) {
            return { rows: state.codes.filter(row => !row.used_at) };
          }
          if (query.includes("UPDATE platform_owner_recovery_codes SET used_at=CURRENT_TIMESTAMP")) {
            state.codes.forEach(row => { if (!row.used_at) row.used_at = true; });
            return { rows: [] };
          }
          if (query.includes("UPDATE users SET password_hash")) {
            state.passwordUpdated = true;
            return { rows: [] };
          }
          if (query.includes("INSERT INTO platform_owner_recovery_codes")) {
            state.inserts.push(values);
            return { rows: [] };
          }
          return { rows: [] };
        },
        release() {}
      };
    }
  };
  const bcrypt = {
    async compare(value, hash) { return value === "a".repeat(40) && hash === "stored-hash"; },
    async hash(value) { return "hash:" + value; }
  };
  const router = createPlatformOwnerSecurityRouter({
    pool, bcrypt, authenticateToken: (req, res, next) => next(),
    checkRateLimit: () => rate,
    validatePassword: value => ({ valid: value.length >= 12 }),
    bootstrapToken: "x".repeat(32), bootstrapEmail: "owner@example.com"
  });
  const layer = router.stack.find(item => item.route?.path === "/recover");
  return { handler: layer.route.stack[0].handle, state };
}

test("owner recovery consumes one code, rotates the remaining set and increments token_version", async () => {
  const { handler, state } = recoveryFixture();
  const res = response();
  await handler({
    body: {
      email: "owner@example.com",
      recoveryCode: "a".repeat(40),
      newPassword: "A-strong-password-2026"
    }
  }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.sessionsRevoked, true);
  assert.equal(res.body.recoveryCodes.length, 10);
  assert.equal(state.passwordUpdated, true);
  assert.equal(state.codes[0].used_at, true);
  assert.equal(state.inserts.length, 10);
  assert.ok(state.queries.some(item => item.sql.includes("token_version=COALESCE(token_version,0)+1")));
  assert.ok(state.queries.some(item => item.sql === "COMMIT"));
});

test("owner recovery rejects invalid codes without changing the password", async () => {
  const { handler, state } = recoveryFixture();
  const res = response();
  await handler({
    body: {
      email: "owner@example.com",
      recoveryCode: "b".repeat(40),
      newPassword: "A-strong-password-2026"
    }
  }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, "OWNER_RECOVERY_PROOF_INVALID");
  assert.equal(state.passwordUpdated, false);
  assert.equal(state.inserts.length, 0);
  assert.ok(state.queries.some(item => item.sql === "ROLLBACK"));
});

test("owner recovery rate-limits before opening a database transaction", async () => {
  const { handler, state } = recoveryFixture({ rate: { allowed: false, retryAfter: 45 } });
  const res = response();
  await handler({ body: {} }, res);
  assert.equal(res.statusCode, 429);
  assert.equal(res.headers["Retry-After"], "45");
  assert.equal(state.queries.length, 0);
});

test("owner recovery fails closed when no owner is established", async () => {
  const { handler } = recoveryFixture({ ownerExists: false });
  const res = response();
  await handler({
    body: {
      email: "owner@example.com",
      recoveryCode: "a".repeat(40),
      newPassword: "A-strong-password-2026"
    }
  }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, "OWNER_RECOVERY_PROOF_INVALID");
});

test("owner recovery rejects weak passwords before database access", async () => {
  const { handler, state } = recoveryFixture();
  const res = response();
  await handler({
    body: { email: "owner@example.com", recoveryCode: "a".repeat(40), newPassword: "weak" }
  }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, "OWNER_RECOVERY_PASSWORD_POLICY");
  assert.equal(state.queries.length, 0);
});
