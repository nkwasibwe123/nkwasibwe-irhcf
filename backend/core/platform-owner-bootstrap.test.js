"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPlatformOwnerBootstrapHandler } = require("./platform-owner-bootstrap");

function response() {
  return { statusCode: 200, headers: {}, body: null,
    status(code) { this.statusCode = code; return this; },
    setHeader(key, value) { this.headers[key] = value; },
    json(body) { this.body = body; return this; } };
}
test("bootstrap requires database and credential dependencies", () => {
  assert.throws(() => createPlatformOwnerBootstrapHandler({}), /PostgreSQL pool/);
});
test("bootstrap creates one owner and returns recovery codes only after commit", async () => {
  const calls = [];
  const pool = {
    async query(sql) {
      calls.push(String(sql));
      if (String(sql).includes("SELECT password_hash")) return { rows: [{ password_hash: "account-hash" }] };
      return { rows: [] };
    },
    async connect() {
      return { async query(sql) {
        calls.push(String(sql));
        if (String(sql).includes("INSERT INTO platform_owners")) return { rows: [{ owner_user_id: 9 }] };
        return { rows: [] };
      }, release() {} };
    }
  };
  const handler = createPlatformOwnerBootstrapHandler({
    pool,
    bcrypt: { async compare(value) { return value === "CurrentPassword!"; }, async hash(value) { return "hash:" + value; } },
    rounds: 10, bootstrapToken: "x".repeat(40), bootstrapEmail: "owner@example.com",
    checkRateLimit() { return { allowed: true }; }
  });
  const res = response();
  await handler({ user: { id: 9, email: "owner@example.com" }, body: { bootstrapToken: "x".repeat(40), password: "CurrentPassword!" } }, res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.recoveryCodes.length, 10);
  assert.ok(calls.some(sql => sql === "COMMIT"));
  assert.ok(calls.some(sql => sql.includes("platform_owner_bootstrapped")));
});
test("bootstrap refuses an environment token shorter than 32 characters", async () => {
  const handler = createPlatformOwnerBootstrapHandler({
    pool: { query() {}, connect() {} }, bcrypt: { compare() {}, hash() {} },
    bootstrapToken: "short", bootstrapEmail: "owner@example.com", checkRateLimit() { return { allowed: true }; }
  });
  const res = response();
  await handler({ user: { id: 1, email: "owner@example.com" }, body: { bootstrapToken: "short", password: "pass" } }, res);
  assert.equal(res.statusCode, 503);
});
