"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPlatformOwnerRecoveryHandler } = require("./platform-owner-recovery");

const CODE = "a".repeat(40);
function response() {
  return { statusCode: 200, headers: {}, body: null,
    status(code) { this.statusCode = code; return this; },
    setHeader(key, value) { this.headers[key] = value; },
    json(body) { this.body = body; return this; } };
}
function fixture({ codeValid = true, rate = { allowed: true }, failAudit = false } = {}) {
  const calls = [];
  const pool = {
    async query(sql, params) {
      calls.push({ sql: String(sql).trim(), params });
      if (String(sql).includes("FROM platform_owners po")) return { rows: [{ owner_user_id: 7 }] };
      if (String(sql).includes("FROM platform_owner_recovery_codes")) return { rows: [{ id: 44, code_hash: "recovery-hash" }] };
      return { rows: [] };
    },
    async connect() {
      return { async query(sql, params) {
        calls.push({ sql: String(sql).trim(), params });
        if (String(sql).includes("UPDATE platform_owner_recovery_codes") && String(sql).includes("RETURNING id")) return { rows: [{ id: 44 }] };
        if (String(sql).includes("INSERT INTO audit_events") && failAudit) throw new Error("audit unavailable");
        return { rows: [] };
      }, release() { calls.push({ sql: "RELEASE" }); } };
    }
  };
  const bcrypt = {
    async compare(code, hash) { return codeValid && code === CODE && hash === "recovery-hash"; },
    async hash(value, rounds) { assert.equal(rounds, 12); return "new-hash:" + value; }
  };
  const handler = createPlatformOwnerRecoveryHandler({
    pool, bcrypt, rounds: 12,
    validatePassword(value) { return { valid: value === "StrongPassword!234" }; },
    checkRateLimit(req, namespace, limit) { assert.equal(namespace, "platform-owner-recovery"); assert.equal(limit, 3); return rate; }
  });
  return { handler, calls };
}
const req = () => ({ body: { email: "owner@example.com", recoveryCode: CODE, newPassword: "StrongPassword!234" } });

test("requires security dependencies", () => {
  assert.throws(() => createPlatformOwnerRecoveryHandler({}), /PostgreSQL pool/);
});
test("recovery consumes one code, changes password, increments token_version and rotates codes", async () => {
  const { handler, calls } = fixture(); const res = response(); await handler(req(), res);
  assert.equal(res.statusCode, 200); assert.equal(res.body.success, true);
  assert.equal(res.body.sessionsRevoked, true); assert.equal(res.body.recoveryCodes.length, 10);
  assert.ok(calls.some(c => /token_version = COALESCE\(token_version, 0\) \+ 1/.test(c.sql)));
  assert.ok(calls.some(c => c.sql === "COMMIT"));
  assert.equal(calls.filter(c => c.sql.includes("INSERT INTO platform_owner_recovery_codes")).length, 10);
  assert.ok(calls.some(c => c.sql.includes("platform_owner_recovered")));
});
test("invalid recovery code and weak password do not mutate data", async () => {
  const bad = fixture({ codeValid: false }); const a = response(); await bad.handler(req(), a);
  assert.equal(a.statusCode, 401); assert.equal(bad.calls.some(c => c.sql === "BEGIN"), false);
  const weak = fixture(); const b = response(); await weak.handler({ body: { ...req().body, newPassword: "weak" } }, b);
  assert.equal(b.statusCode, 400); assert.equal(weak.calls.length, 0);
});
test("rate limit is applied before database access", async () => {
  const limited = fixture({ rate: { allowed: false, retryAfter: 45 } }); const res = response();
  await limited.handler(req(), res); assert.equal(res.statusCode, 429);
  assert.equal(res.headers["Retry-After"], "45"); assert.equal(limited.calls.length, 0);
});
test("audit failure rolls back password and recovery changes", async () => {
  const { handler, calls } = fixture({ failAudit: true }); const res = response(); await handler(req(), res);
  assert.equal(res.statusCode, 503); assert.ok(calls.some(c => c.sql === "ROLLBACK"));
  assert.ok(!calls.some(c => c.sql === "COMMIT"));
});
