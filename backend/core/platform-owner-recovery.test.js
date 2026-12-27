"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPlatformOwnerRecoveryHandler, createPlatformOwnerRecoveryCodesIssuer } = require("./platform-owner-recovery");

const CODE = "a".repeat(40);
function response() {
  return {
    statusCode: 200, headers: {}, body: null,
    status(code) { this.statusCode = code; return this; },
    setHeader(key, value) { this.headers[key] = value; },
    json(body) { this.body = body; return this; }
  };
}
function fixture({ codeValid = true, rate = { allowed: true }, failAudit = false } = {}) {
  const calls = [];
  const pool = {
    async query(sql, params) {
      calls.push({ sql: String(sql).trim(), params });
      if (String(sql).includes("FROM platform_owners po")) return { rows: [{ owner_user_id: 7 }] };
      if (String(sql).includes("FROM platform_owner_recovery_codes")) {
        return { rows: [{ id: 44, code_hash: "recovery-hash" }] };
      }
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql, params) {
          calls.push({ sql: String(sql).trim(), params });
          if (String(sql).includes("UPDATE platform_owner_recovery_codes") && String(sql).includes("RETURNING id")) {
            return { rows: [{ id: 44 }] };
          }
          if (String(sql).includes("INSERT INTO audit_events") && failAudit) throw new Error("audit unavailable");
          return { rows: [] };
        },
        release() { calls.push({ sql: "RELEASE", params: [] }); }
      };
    }
  };
  const bcrypt = {
    async compare(code, hash) { return codeValid && code === CODE && hash === "recovery-hash"; },
    async hash(value, rounds) { assert.equal(rounds, 12); return "new-hash:" + value; }
  };
  const handler = createPlatformOwnerRecoveryHandler({
    pool, bcrypt, rounds: 12,
    validatePassword(value) { return { valid: value === "StrongPassword!234" }; },
    checkRateLimit(req, namespace, limit) {
      assert.equal(namespace, "platform-owner-recovery");
      assert.equal(limit, 3);
      return rate;
    }
  });
  return { handler, calls };
}
const req = () => ({
  body: { email: "owner@example.com", recoveryCode: CODE, newPassword: "StrongPassword!234" }
});

test("owner recovery requires database, bcrypt, password policy and rate limit dependencies", () => {
  assert.throws(() => createPlatformOwnerRecoveryHandler({}), /PostgreSQL pool/);
});

test("valid recovery code resets owner password, revokes sessions and rotates codes", async () => {
  const { handler, calls } = fixture();
  const res = response();
  await handler(req(), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.sessionsRevoked, true);
  assert.equal(res.body.recoveryCodes.length, 10);
  assert.ok(calls.some(c => String(c?.sql || "").includes("auth_version = COALESCE(auth_version, 0) + 1")));
  assert.ok(calls.some(c => String(c?.sql || "").includes("UPDATE platform_owner_recovery_codes") && String(c?.sql || "").includes("used_at = COALESCE")));
  assert.equal(calls.filter(c => String(c?.sql || "").includes("INSERT INTO platform_owner_recovery_codes")).length, 10);
  assert.ok(calls.some(c => String(c?.sql || "").includes("platform_owner_recovered")));
  assert.ok(calls.some(c => c.sql === "COMMIT"));
});

test("invalid recovery code and invalid password policy do not change credentials", async () => {
  const invalidCode = fixture({ codeValid: false });
  const a = response();
  await invalidCode.handler(req(), a);
  assert.equal(a.statusCode, 401);
  assert.equal(a.body.code, "OWNER_RECOVERY_PROOF_INVALID");
  assert.equal(invalidCode.calls.some(c => c.sql === "BEGIN"), false);

  const policy = fixture();
  const b = response();
  await policy.handler({ body: { ...req().body, newPassword: "weak" } }, b);
  assert.equal(b.statusCode, 400);
  assert.equal(b.body.code, "OWNER_RECOVERY_PASSWORD_POLICY");
  assert.equal(policy.calls.length, 0);
});

test("owner recovery rate limits attempts before querying owner records", async () => {
  const limited = fixture({ rate: { allowed: false, retryAfter: 45 } });
  const res = response();
  await limited.handler(req(), res);
  assert.equal(res.statusCode, 429);
  assert.equal(res.headers["Retry-After"], "45");
  assert.equal(limited.calls.length, 0);
});

test("owner recovery fails closed and rolls back if audit persistence fails", async () => {
  const { handler, calls } = fixture({ failAudit: true });
  const res = response();
  await handler(req(), res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "OWNER_RECOVERY_UNAVAILABLE");
  assert.ok(calls.some(c => c.sql === "ROLLBACK"));
  assert.ok(!calls.some(c => c.sql === "COMMIT"));
});

test("only the verified owner can rotate recovery codes after password confirmation", async () => {
  const calls = [];
  const pool = {
    async query(sql, params) {
      calls.push({ sql: String(sql).trim(), params });
      if (String(sql).includes("SELECT password_hash")) return { rows: [{ password_hash: "owner-hash" }] };
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql, params) { calls.push({ sql: String(sql).trim(), params }); return { rows: [] }; },
        release() { calls.push({ sql: "RELEASE", params: [] }); }
      };
    }
  };
  let hashCount = 0;
  const bcrypt = {
    async compare(password, hash) { return password === "CurrentPassword!234" && hash === "owner-hash"; },
    async hash(value, rounds) {
      assert.equal(rounds, 12);
      assert.match(value, /^[a-f0-9]{40}$/);
      hashCount += 1;
      return "opaque-bcrypt-hash-" + hashCount;
    }
  };
  const issuer = createPlatformOwnerRecoveryCodesIssuer({
    pool, bcrypt, rounds: 12,
    checkRateLimit(req, namespace, limit) {
      assert.equal(namespace, "platform-owner-recovery-codes");
      assert.equal(limit, 3);
      return { allowed: true };
    }
  });
  const res = response();
  await issuer({
    user: { id: 7, is_owner: true },
    body: { password: "CurrentPassword!234", confirmRotation: true }
  }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.recoveryCodes.length, 10);
  assert.ok(res.body.recoveryCodes.every(code => /^[a-f0-9]{40}$/.test(code)));
  assert.equal(calls.filter(call => String(call?.sql || "").includes("INSERT INTO platform_owner_recovery_codes")).length, 10);
  assert.ok(calls.some(call => String(call?.sql || "").includes("platform_owner_recovery_codes_rotated")));
  assert.ok(calls.some(call => call.sql === "COMMIT"));
  assert.ok(!calls.some(call => String(JSON.stringify(call.params) || "").includes(res.body.recoveryCodes[0])));
});

test("recovery-code rotation denies non-owners, missing confirmation and wrong passwords", async () => {
  const pool = {
    async query() { return { rows: [{ password_hash: "owner-hash" }] }; },
    async connect() { throw new Error("must not connect"); }
  };
  const bcrypt = {
    async compare(password) { return password === "CurrentPassword!234"; },
    async hash(value) { return "hashed:" + value; }
  };
  const issuer = createPlatformOwnerRecoveryCodesIssuer({
    pool, bcrypt,
    checkRateLimit() { return { allowed: true }; }
  });
  const nonOwner = response();
  await issuer({ user: { id: 8, is_owner: false }, body: {} }, nonOwner);
  assert.equal(nonOwner.statusCode, 403);

  const noConfirm = response();
  await issuer({ user: { id: 7, is_owner: true }, body: { password: "CurrentPassword!234" } }, noConfirm);
  assert.equal(noConfirm.statusCode, 400);

  const wrongPassword = response();
  await issuer({ user: { id: 7, is_owner: true }, body: { password: "wrong", confirmRotation: true } }, wrongPassword);
  assert.equal(wrongPassword.statusCode, 401);
});

