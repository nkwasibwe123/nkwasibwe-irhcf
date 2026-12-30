"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNccDeviceRecoveryRouter } = require("./ncc-device-recovery-routes");

function makeResponse() {
  return {
    statusCode: 200, headers: {}, body: null,
    set(name, value) { this.headers[name] = value; return this; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; }
  };
}
function routeHandler(router, path) {
  const layer = router.stack.find(item => item.route?.path === path && item.route.methods.post);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

test("requires authenticated recovery service and rate limiter", () => {
  assert.throws(() => createNccDeviceRecoveryRouter(), /recovery service/);
  assert.throws(() => createNccDeviceRecoveryRouter({
    recovery: { begin() {}, complete() {} }, authenticateToken() {}
  }), /rate limiting/);
});

test("begin scopes recovery to authenticated user and returns no-store challenge", async () => {
  let input;
  const router = createNccDeviceRecoveryRouter({
    recovery: { async begin(value) { input = value; return { requestId: "req", challenge: "one-time" }; }, async complete() {} },
    authenticateToken() {}, checkRateLimit: () => ({ allowed: true })
  });
  const req = { user: { id: 9 }, body: { replacementDeviceId: "device", publicKey: { kty: "EC" } } };
  const res = makeResponse();
  await routeHandler(router, "/begin")(req, res);
  assert.equal(input.userId, 9);
  assert.equal(input.replacementDeviceId, "device");
  assert.equal(res.statusCode, 202);
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.equal(res.body.recovery.challenge, "one-time");
});

test("complete forwards server-verifiable identity proof and one-time code", async () => {
  let input;
  const router = createNccDeviceRecoveryRouter({
    recovery: { async begin() {}, async complete(value) { input = value; return { success: true, oldDeviceRevoked: true }; } },
    authenticateToken() {}, checkRateLimit: () => ({ allowed: true })
  });
  const req = { user: { id: 11 }, body: {
    requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", challenge: "challenge",
    signature: "signature", recoveryCode: "ABCD1234ABCD1234ABCD", identityProof: { type: "verified-session-proof" }
  } };
  const res = makeResponse();
  await routeHandler(router, "/complete")(req, res);
  assert.equal(input.userId, 11);
  assert.deepEqual(input.identityProof, { type: "verified-session-proof" });
  assert.equal(input.recoveryCode, "ABCD1234ABCD1234ABCD");
  assert.equal(res.body.success, true);
});

test("rate limit blocks before recovery work", async () => {
  let called = false;
  const router = createNccDeviceRecoveryRouter({
    recovery: { async begin() { called = true; }, async complete() {} },
    authenticateToken() {}, checkRateLimit: () => ({ allowed: false, retryAfter: 30 })
  });
  const layer = router.stack.find(item => item.route?.path === "/begin").route.stack[1].handle;
  const res = makeResponse();
  let nextCalled = false;
  layer({ user: { id: 1 } }, res, () => { nextCalled = true; });
  assert.equal(res.statusCode, 429);
  assert.equal(res.headers["Retry-After"], "30");
  assert.equal(called, false);
  assert.equal(nextCalled, false);
});

test("maps known recovery failures without exposing internal errors", async () => {
  const router = createNccDeviceRecoveryRouter({
    recovery: { async begin() { const error = new Error("private detail"); error.code = "NCC_IDENTITY_PROOF_INVALID"; throw error; }, async complete() {} },
    authenticateToken() {}, checkRateLimit: () => ({ allowed: true })
  });
  const res = makeResponse();
  await routeHandler(router, "/begin")({ user: { id: 3 }, body: {} }, res);
  assert.equal(res.statusCode, 401);
  assert.deepEqual(res.body, { success: false, code: "NCC_IDENTITY_PROOF_INVALID" });
});

test("Google re-authentication start is authenticated, user-scoped, and no-store", async () => {
  let input;
  const router = createNccDeviceRecoveryRouter({
    recovery: { async begin() {}, async complete() {} },
    googleProof: { async begin(value) {
      input = value;
      return { authorizationUrl: "https://accounts.google.test/authorize", transactionId: "tx" };
    } },
    authenticateToken() {}, checkRateLimit: () => ({ allowed: true })
  });
  const res = makeResponse();
  await routeHandler(router, "/google/begin")({
    user: { id: 21 }, body: { requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }
  }, res);
  assert.deepEqual(input, { userId: 21, recoveryRequestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.equal(res.body.google.transactionId, "tx");
});

test("Google re-authentication start rejects malformed request before OAuth work", async () => {
  let called = false;
  const router = createNccDeviceRecoveryRouter({
    recovery: { async begin() {}, async complete() {} },
    googleProof: { async begin() { called = true; } },
    authenticateToken() {}, checkRateLimit: () => ({ allowed: true })
  });
  const res = makeResponse();
  await routeHandler(router, "/google/begin")({ user: { id: 21 }, body: {} }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(called, false);
});
