"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const { createPasswordRecoveryRouter } = require("./password-recovery");

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; }
  };
}

function handler(router, method, path) {
  const layer = router.stack.find(item => item.route?.path === path && item.route.methods[method]);
  assert.ok(layer, "expected route " + method.toUpperCase() + " " + path);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function routerFor(pool, secret = "test-only-secret") {
  return createPasswordRecoveryRouter({ pool, jwtSecret: secret });
}

const originalEnv = {
  key: process.env.RESEND_API_KEY,
  from: process.env.AUTH_EMAIL_FROM,
  fetch: global.fetch
};

test("password recovery router exposes request and confirm endpoints", () => {
  const router = routerFor({ query: async () => ({ rows: [] }) });
  assert.deepEqual(
    router.stack.filter(layer => layer.route).map(layer => layer.route.path),
    ["/request", "/confirm"]
  );
});

test("request rejects malformed email before rate-limit or account queries", async () => {
  let queries = 0;
  const router = routerFor({ query: async () => { queries++; return { rows: [] }; } });
  const res = response();
  await handler(router, "post", "/request")({ body: { email: "not-an-email" }, ip: "127.0.0.1" }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, "INVALID_EMAIL");
  assert.equal(queries, 1, "only the lazy schema initialization should run");
});

test("request fails closed when email delivery is not configured", async () => {
  delete process.env.RESEND_API_KEY;
  delete process.env.AUTH_EMAIL_FROM;
  const calls = [];
  const router = routerFor({ query: async sql => { calls.push(sql); return { rows: [] }; } });
  const res = response();
  await handler(router, "post", "/request")({ body: { email: "person@example.com" }, ip: "127.0.0.1" }, res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "PASSWORD_RECOVERY_EMAIL_NOT_CONFIGURED");
  assert.equal(calls.length, 1);
});

test("request fails closed when the authentication signing secret is missing", async () => {
  process.env.RESEND_API_KEY = "test-key";
  process.env.AUTH_EMAIL_FROM = "Nkwasibwe Test <onboarding@resend.dev>";
  const router = routerFor({ query: async () => ({ rows: [] }) }, "");
  const res = response();
  await handler(router, "post", "/request")({ body: { email: "person@example.com" }, ip: "127.0.0.1" }, res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "AUTH_NOT_CONFIGURED");
});

test("request does not disclose whether an account exists", async () => {
  process.env.RESEND_API_KEY = "test-key";
  process.env.AUTH_EMAIL_FROM = "Nkwasibwe Test <onboarding@resend.dev>";
  const calls = [];
  const pool = {
    query: async (sql) => {
      calls.push(sql);
      if (sql.includes("COUNT(*) FILTER")) return { rows: [{ ip_count: 1, email_count: 1 }] };
      if (sql.includes("SELECT id, email FROM users")) return { rows: [] };
      return { rows: [] };
    }
  };
  const router = routerFor(pool);
  const res = response();
  await handler(router, "post", "/request")({ body: { email: "unknown@example.com" }, ip: "127.0.0.1" }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.match(res.body.message, /Niba iyi email/);
  assert.ok(calls.some(sql => sql.includes("SELECT id, email FROM users")));
});

test("confirm rejects malformed code and weak password before touching the database", async () => {
  let queries = 0;
  const router = routerFor({ query: async () => { queries++; return { rows: [] }; }, connect: async () => { throw new Error("must not connect"); } });
  const res = response();
  await handler(router, "post", "/confirm")({
    body: { email: "person@example.com", code: "123", password: "short" }
  }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, "INVALID_RESET_INPUT");
  assert.equal(queries, 0);
});

test("confirm rejects an expired or unknown code and rolls back", async () => {
  const statements = [];
  const client = {
    query: async sql => {
      statements.push(sql);
      if (sql.includes("SELECT pr.id AS reset_id")) return { rows: [] };
      return { rows: [] };
    },
    release() { statements.push("RELEASE"); }
  };
  const pool = {
    query: async () => ({ rows: [] }),
    connect: async () => client
  };
  const router = routerFor(pool);
  const res = response();
  await handler(router, "post", "/confirm")({
    body: { email: "person@example.com", code: "123456", password: "correct-horse-battery" }
  }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, "RESET_CODE_INVALID");
  assert.ok(statements.includes("ROLLBACK"));
  assert.ok(!statements.includes("COMMIT"));
  assert.ok(statements.includes("RELEASE"));
});

test("confirm hashes the new password, consumes the code, and commits atomically", async () => {
  const secret = "test-only-secret";
  const code = "012345";
  const codeHash = crypto.createHmac("sha256", secret).update(code).digest("hex");
  const statements = [];
  const client = {
    query: async (sql, args) => {
      statements.push({ sql, args });
      if (sql.includes("SELECT pr.id AS reset_id")) {
        return { rows: [{ reset_id: 9, user_id: 42, code_hash: codeHash, attempts: 0, name: "Test", email: "person@example.com" }] };
      }
      if (sql.includes("UPDATE users SET password_hash")) {
        assert.equal(await bcrypt.compare("new-secure-password", args[0]), true);
      }
      return { rows: [] };
    },
    release() { statements.push({ sql: "RELEASE" }); }
  };
  const router = routerFor({ query: async () => ({ rows: [] }), connect: async () => client }, secret);
  const res = response();
  await handler(router, "post", "/confirm")({
    body: { email: "person@example.com", code, password: "new-secure-password" }
  }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.ok(statements.some(item => item.sql.includes("password_changed_at = NOW()")));
  assert.ok(statements.some(item => item.sql.includes("UPDATE password_reset_codes SET consumed_at")));
  assert.ok(statements.some(item => item.sql === "COMMIT"));
  assert.ok(!statements.some(item => item.sql === "ROLLBACK"));
});

test.after(() => {
  if (originalEnv.key === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = originalEnv.key;
  if (originalEnv.from === undefined) delete process.env.AUTH_EMAIL_FROM;
  else process.env.AUTH_EMAIL_FROM = originalEnv.from;
  global.fetch = originalEnv.fetch;
});
