"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createExternalAccessStepUpMiddleware } = require("./external-access-step-up");

function makeResponse() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}
function jwtFor(claims, error = null) {
  return { verify(token, secret, options) {
    assert.equal(token, "signed-proof");
    assert.equal(secret, "test-secret");
    assert.equal(options.issuer, "nkwasibwe-irhcf");
    assert.equal(options.audience, "nkwasibwe-irhcf-client");
    if (error) throw error;
    return claims;
  } };
}
function request(userId = 7, token = "signed-proof") {
  return { user: { id: userId }, headers: { "x-irhcf-step-up": token } };
}

test("middleware requires a PostgreSQL pool, JWT verifier and secret", () => {
  assert.throws(() => createExternalAccessStepUpMiddleware({}), /PostgreSQL pool/);
  assert.throws(() => createExternalAccessStepUpMiddleware({ pool: { query() {} } }), /JWT verifier/);
  assert.throws(() => createExternalAccessStepUpMiddleware({ pool: { query() {} }, jwt: { verify() {} } }), /JWT secret/);
});

test("middleware atomically consumes a valid, account-bound, one-time proof", async () => {
  const calls = [];
  const pool = { async query(sql, params) { calls.push({ sql, params }); return { rows: [{ token_id: "11111111-1111-4111-8111-111111111111" }] }; } };
  const middleware = createExternalAccessStepUpMiddleware({
    pool, jwt: jwtFor({ id: 7, purpose: "external_access", jti: "11111111-1111-4111-8111-111111111111" }),
    secret: "test-secret"
  });
  const req = request();
  const res = makeResponse();
  let nextCalled = false;
  await middleware(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(req.externalAccessStepUp.userId, 7);
  assert.ok(calls[0].sql.includes("consumed_at IS NULL"));
  assert.ok(calls[0].sql.includes("expires_at > CURRENT_TIMESTAMP"));
  assert.deepEqual(calls[0].params, ["11111111-1111-4111-8111-111111111111", 7]);
});

test("middleware rejects missing and invalid tokens", async () => {
  const pool = { async query() { throw new Error("must not query"); } };
  const middleware = createExternalAccessStepUpMiddleware({
    pool, jwt: jwtFor({ id: 7, purpose: "external_access", jti: "11111111-1111-4111-8111-111111111111" }, new Error("bad")),
    secret: "test-secret"
  });
  const missing = makeResponse();
  await middleware(request(7, ""), missing, () => assert.fail("next must not run"));
  assert.equal(missing.statusCode, 403);
  const invalid = makeResponse();
  await middleware(request(), invalid, () => assert.fail("next must not run"));
  assert.equal(invalid.body.code, "STEP_UP_TOKEN_INVALID");
});

test("middleware rejects proof for another user or another purpose", async () => {
  const pool = { async query() { assert.fail("must not consume a mismatched proof"); } };
  const wrongUser = createExternalAccessStepUpMiddleware({
    pool, jwt: jwtFor({ id: 8, purpose: "external_access", jti: "11111111-1111-4111-8111-111111111111" }), secret: "test-secret"
  });
  const a = makeResponse();
  await wrongUser(request(7), a, () => assert.fail("next must not run"));
  assert.equal(a.body.code, "STEP_UP_TOKEN_SCOPE_MISMATCH");
  const wrongPurpose = createExternalAccessStepUpMiddleware({
    pool, jwt: jwtFor({ id: 7, purpose: "admin", jti: "11111111-1111-4111-8111-111111111111" }), secret: "test-secret"
  });
  const b = makeResponse();
  await wrongPurpose(request(7), b, () => assert.fail("next must not run"));
  assert.equal(b.body.code, "STEP_UP_TOKEN_SCOPE_MISMATCH");
});

test("middleware denies consumed or expired proof and fails closed on database error", async () => {
  const claims = { id: 7, purpose: "external_access", jti: "11111111-1111-4111-8111-111111111111" };
  const denied = createExternalAccessStepUpMiddleware({
    pool: { async query() { return { rows: [] }; } }, jwt: jwtFor(claims), secret: "test-secret"
  });
  const res = makeResponse();
  await denied(request(), res, () => assert.fail("next must not run"));
  assert.equal(res.body.code, "STEP_UP_TOKEN_ALREADY_USED");
  const unavailable = createExternalAccessStepUpMiddleware({
    pool: { async query() { throw new Error("db down"); } }, jwt: jwtFor(claims), secret: "test-secret"
  });
  const failed = makeResponse();
  await unavailable(request(), failed, () => assert.fail("next must not run"));
  assert.equal(failed.statusCode, 503);
  assert.equal(failed.body.code, "STEP_UP_VERIFICATION_UNAVAILABLE");
});
