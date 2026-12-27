"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPlatformOwnerBootstrapHandler } = require("./platform-owner-bootstrap");

function response() {
  return {
    statusCode: 200, headers: {}, body: null,
    status(code) { this.statusCode = code; return this; },
    setHeader(key, value) { this.headers[key] = value; },
    json(body) { this.body = body; return this; }
  };
}
function fixture({ passwordValid = true, ownerExists = false, rate = { allowed: true }, failAudit = false } = {}) {
  const calls = [];
  const pool = {
    async query(sql, params) {
      calls.push({ sql: String(sql).trim(), params });
      if (String(sql).includes("SELECT password_hash")) return { rows: [{ password_hash: "hash" }] };
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql, params) {
          calls.push({ sql: String(sql).trim(), params });
          if (String(sql).includes("INSERT INTO platform_owners")) {
            return { rows: ownerExists ? [] : [{ owner_user_id: 7, created_at: new Date("2026-12-27T12:00:00Z") }] };
          }
          if (String(sql).includes("INSERT INTO audit_events") && failAudit) throw new Error("audit unavailable");
          return { rows: [] };
        },
        release() { calls.push({ sql: "RELEASE", params: [] }); }
      };
    }
  };
  const bcrypt = { async hash(value, rounds) { assert.equal(rounds, 12); return "recovery-hash:" + value; }, async compare(password, hash) {
    assert.equal(password, "correct-horse");
    assert.equal(hash, "hash");
    return passwordValid;
  } };
  const checkRateLimit = (req, namespace, limit) => {
    assert.equal(namespace, "platform-owner-bootstrap");
    assert.equal(limit, 3);
    return rate;
  };
  const handler = createPlatformOwnerBootstrapHandler({
    pool, bcrypt, bootstrapToken: "0123456789abcdef0123456789abcdef",
    bootstrapEmail: "owner@example.com", checkRateLimit
  });
  return { handler, calls };
}
const validReq = () => ({
  user: { id: 7, email: "owner@example.com", is_owner: false },
  body: { password: "correct-horse", bootstrapToken: "0123456789abcdef0123456789abcdef" }
});

test("owner bootstrap requires its dependencies", () => {
  assert.throws(() => createPlatformOwnerBootstrapHandler({}), /PostgreSQL pool/);
});

test("owner bootstrap requires configured secret and matching registered email", async () => {
  const unconfigured = createPlatformOwnerBootstrapHandler({
    pool: { query() {}, connect() {} }, bcrypt: { compare() {}, hash() {} },
    bootstrapToken: "", bootstrapEmail: "",
    checkRateLimit() { return { allowed: true }; }
  });
  const a = response();
  await unconfigured(validReq(), a);
  assert.equal(a.statusCode, 503);
  assert.equal(a.body.code, "OWNER_BOOTSTRAP_NOT_CONFIGURED");

  const { handler } = fixture();
  const b = response();
  await handler({ ...validReq(), user: { id: 7, email: "attacker@example.com" } }, b);
  assert.equal(b.statusCode, 403);
  assert.equal(b.body.code, "OWNER_BOOTSTRAP_PROOF_INVALID");
});

test("owner bootstrap atomically establishes one owner and writes a critical audit event", async () => {
  const { handler, calls } = fixture();
  const res = response();
  await handler(validReq(), res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.owner.userId, 7);
  assert.equal(res.body.owner.isOwner, true);
  assert.equal(res.body.recoveryCodes.length, 10);
  assert.ok(calls.filter(c => c.sql.includes("INSERT INTO platform_owner_recovery_codes")).length === 10);
  assert.ok(calls.some(c => c.sql === "BEGIN"));
  assert.ok(calls.some(c => c.sql.includes("ON CONFLICT (singleton_key) DO NOTHING")));
  assert.ok(calls.some(c => c.sql.includes("platform_owner_bootstrapped")));
  assert.ok(calls.some(c => c.sql === "COMMIT"));
});

test("owner bootstrap cannot replace an existing owner", async () => {
  const { handler, calls } = fixture({ ownerExists: true });
  const res = response();
  await handler(validReq(), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "PLATFORM_OWNER_ALREADY_ESTABLISHED");
  assert.ok(calls.some(c => c.sql === "ROLLBACK"));
  assert.ok(!calls.some(c => c.sql.includes("platform_owner_bootstrapped")));
});

test("owner bootstrap rejects invalid password, invalid token and rate-limited attempts", async () => {
  const wrongPassword = fixture({ passwordValid: false });
  const a = response();
  await wrongPassword.handler(validReq(), a);
  assert.equal(a.statusCode, 401);
  assert.equal(a.body.code, "OWNER_BOOTSTRAP_CREDENTIALS_INVALID");

  const wrongToken = fixture();
  const b = response();
  await wrongToken.handler({ ...validReq(), body: { ...validReq().body, bootstrapToken: "wrong-token" } }, b);
  assert.equal(b.statusCode, 403);
  assert.equal(b.body.code, "OWNER_BOOTSTRAP_PROOF_INVALID");

  const limited = fixture({ rate: { allowed: false, retryAfter: 60 } });
  const c = response();
  await limited.handler(validReq(), c);
  assert.equal(c.statusCode, 429);
  assert.equal(c.headers["Retry-After"], "60");
  assert.equal(limited.calls.length, 0);
});

test("owner bootstrap fails closed when the audit transaction fails", async () => {
  const { handler, calls } = fixture({ failAudit: true });
  const res = response();
  await handler(validReq(), res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "OWNER_BOOTSTRAP_UNAVAILABLE");
  assert.ok(calls.some(c => c.sql === "ROLLBACK"));
  assert.ok(!calls.some(c => c.sql === "COMMIT"));
});
