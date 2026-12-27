"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPlatformOwnerRecoveryCodesIssuer } = require("./platform-owner-recovery-codes-issuer");

function response() {
  return {
    statusCode: 200, body: null, headers: {},
    status(code) { this.statusCode = code; return this; },
    setHeader(key, value) { this.headers[key] = value; },
    json(body) { this.body = body; return this; }
  };
}
function fixture({ passwordValid = true, owner = true, rate = { allowed: true }, failAudit = false } = {}) {
  const calls = [];
  const pool = {
    async query(sql, params) {
      calls.push({ sql: String(sql).trim(), params });
      return { rows: [{ password_hash: "hash" }] };
    },
    async connect() {
      return {
        async query(sql, params) {
          calls.push({ sql: String(sql).trim(), params });
          if (String(sql).includes("INSERT INTO audit_events") && failAudit) throw new Error("audit down");
          return { rows: [] };
        },
        release() { calls.push({ sql: "RELEASE", params: [] }); }
      };
    }
  };
  let hashCount = 0;
  const bcrypt = {
    async compare(password, hash) { return password === "correct-horse" && hash === "hash" && passwordValid; },
    async hash(code, rounds) {
      assert.equal(rounds, 12);
      assert.match(code, /^[a-f0-9]{40}$/);
      hashCount += 1;
      return "opaque-bcrypt-hash-" + hashCount;
    }
  };
  const handler = createPlatformOwnerRecoveryCodesIssuer({
    pool, bcrypt, rounds: 12,
    checkRateLimit(req, namespace, limit) {
      assert.equal(namespace, "platform-owner-recovery-code-rotation");
      assert.equal(limit, 3);
      return rate;
    }
  });
  return { handler, calls, owner };
}

test("recovery-code rotation requires dependencies", () => {
  assert.throws(() => createPlatformOwnerRecoveryCodesIssuer({}), /PostgreSQL pool/);
});

test("verified owner can rotate codes after password confirmation", async () => {
  const { handler, calls } = fixture();
  const res = response();
  await handler({ user: { id: 7, is_owner: true }, body: { password: "correct-horse", confirmRotation: true } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.recoveryCodes.length, 10);
  assert.ok(calls.some(c => c.sql.includes("UPDATE platform_owner_recovery_codes")));
  assert.equal(calls.filter(c => c.sql.includes("INSERT INTO platform_owner_recovery_codes")).length, 10);
  assert.ok(calls.some(c => c.sql.includes("platform_owner_recovery_codes_rotated")));
  assert.ok(calls.some(c => c.sql === "COMMIT"));
  assert.ok(!calls.some(call => String(JSON.stringify(call.params) || "").match(/[a-f0-9]{40}/)));
});

test("non-owner, wrong password and rate-limited requests cannot rotate codes", async () => {
  const denied = fixture({ owner: false });
  const a = response();
  await denied.handler({ user: { id: 7, is_owner: false }, body: { password: "correct-horse" } }, a);
  assert.equal(a.statusCode, 403);
  assert.equal(denied.calls.length, 0);

  const wrong = fixture({ passwordValid: false });
  const b = response();
  await wrong.handler({ user: { id: 7, is_owner: true }, body: { password: "correct-horse", confirmRotation: true } }, b);
  assert.equal(b.statusCode, 401);

  const limited = fixture({ rate: { allowed: false, retryAfter: 20 } });
  const c = response();
  await limited.handler({ user: { id: 7, is_owner: true }, body: { password: "correct-horse" } }, c);
  assert.equal(c.statusCode, 429);
  assert.equal(limited.calls.length, 0);
});

test("recovery-code rotation requires explicit confirmation", async () => {
  const { handler, calls } = fixture();
  const res = response();
  await handler({ user: { id: 7, is_owner: true }, body: { password: "correct-horse", confirmRotation: false } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
});

test("recovery-code rotation rolls back if audit persistence fails", async () => {
  const { handler, calls } = fixture({ failAudit: true });
  const res = response();
  await handler({ user: { id: 7, is_owner: true }, body: { password: "correct-horse", confirmRotation: true } }, res);
  assert.equal(res.statusCode, 503);
  assert.ok(calls.some(c => c.sql === "ROLLBACK"));
  assert.ok(!calls.some(c => c.sql === "COMMIT"));
});
