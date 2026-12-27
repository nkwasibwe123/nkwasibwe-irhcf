"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createExternalAccessStepUpIssuer } = require("./external-access-step-up-issuer");

function response() {
  return {
    statusCode: 200, headers: {}, body: null,
    status(code) { this.statusCode = code; return this; },
    setHeader(key, value) { this.headers[key] = value; },
    json(body) { this.body = body; return this; }
  };
}
function dependencies({ passwordValid = true, rate = { allowed: true }, failQuery = false } = {}) {
  const calls = [];
  return {
    calls,
    pool: { async query(sql, params) {
      calls.push({ sql: String(sql).trim(), params });
      if (failQuery) throw new Error("database unavailable");
      if (String(sql).includes("SELECT password_hash")) return { rows: [{ password_hash: "bcrypt-hash" }] };
      return { rows: [] };
    } },
    bcrypt: { async compare(password, hash) {
      assert.equal(password, "correct-horse");
      assert.equal(hash, "bcrypt-hash");
      return passwordValid;
    } },
    jwt: { sign(claims, secret, options) {
      assert.equal(secret, "test-secret");
      assert.equal(claims.id, 7);
      assert.equal(claims.purpose, "external_access");
      assert.match(claims.jti, /^[0-9a-f-]{36}$/i);
      assert.equal(options.expiresIn, "5m");
      return "signed-one-time-proof";
    } },
    checkRateLimit(req, namespace, limit) {
      assert.equal(namespace, "external-access-step-up");
      assert.equal(limit, 5);
      return rate;
    }
  };
}

test("issuer requires dependencies", () => {
  assert.throws(() => createExternalAccessStepUpIssuer({}), /PostgreSQL pool/);
});

test("issuer verifies current password and creates an audited one-time proof", async () => {
  const deps = dependencies();
  const handler = createExternalAccessStepUpIssuer({
    ...deps, secret: "test-secret"
  });
  const res = response();
  await handler({ user: { id: 7 }, body: { password: "correct-horse" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.stepUpToken, "signed-one-time-proof");
  assert.equal(res.body.singleUse, true);
  assert.equal(deps.calls.length, 3);
  assert.ok(deps.calls[1].sql.includes("INSERT INTO external_access_step_up_tokens"));
  assert.ok(deps.calls[2].sql.includes("external_access_step_up_verified"));
});

test("issuer rejects missing, oversized and incorrect passwords without issuing proofs", async () => {
  const deps = dependencies({ passwordValid: false });
  const handler = createExternalAccessStepUpIssuer({ ...deps, secret: "test-secret" });
  const wrong = response();
  await handler({ user: { id: 7 }, body: { password: "correct-horse" } }, wrong);
  assert.equal(wrong.statusCode, 401);
  assert.equal(wrong.body.code, "STEP_UP_CREDENTIALS_INVALID");
  assert.equal(deps.calls.length, 1);
  const missing = response();
  await handler({ user: { id: 7 }, body: {} }, missing);
  assert.equal(missing.statusCode, 400);
  const oversized = response();
  await handler({ user: { id: 7 }, body: { password: "x".repeat(257) } }, oversized);
  assert.equal(oversized.statusCode, 400);
});

test("issuer rate limits and does not query credentials when blocked", async () => {
  const deps = dependencies({ rate: { allowed: false, retryAfter: 30 } });
  const handler = createExternalAccessStepUpIssuer({ ...deps, secret: "test-secret" });
  const res = response();
  await handler({ user: { id: 7 }, body: { password: "correct-horse" } }, res);
  assert.equal(res.statusCode, 429);
  assert.equal(res.headers["Retry-After"], "30");
  assert.equal(deps.calls.length, 0);
});

test("issuer fails closed if persistence or audit is unavailable", async () => {
  const deps = dependencies({ failQuery: true });
  const handler = createExternalAccessStepUpIssuer({ ...deps, secret: "test-secret" });
  const res = response();
  await handler({ user: { id: 7 }, body: { password: "correct-horse" } }, res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "STEP_UP_AUTH_UNAVAILABLE");
  assert.equal(res.body.stepUpToken, undefined);
});

test("issuer refuses to operate without a signing secret", async () => {
  const deps = dependencies();
  const handler = createExternalAccessStepUpIssuer({ ...deps, secret: "" });
  const res = response();
  await handler({ user: { id: 7 }, body: { password: "correct-horse" } }, res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "STEP_UP_AUTH_NOT_CONFIGURED");
  assert.equal(deps.calls.length, 0);
});
