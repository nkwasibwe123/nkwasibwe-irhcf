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
function routeHandler(router, path, method = "post") {
  const layer = router.stack.find(item => item.route?.path === path && item.route.methods[method]);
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
    }, async complete() {} },
    googleRecoveryFrontendOrigin: "https://app.example.test",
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
    googleProof: { async begin() { called = true; }, async complete() {} },
    googleRecoveryFrontendOrigin: "https://app.example.test",
    authenticateToken() {}, checkRateLimit: () => ({ allowed: true })
  });
  const res = makeResponse();
  await routeHandler(router, "/google/begin")({ user: { id: 21 }, body: {} }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(called, false);
});


test("Google callback relays only to the configured origin and disables caching", () => {
  const router = createNccDeviceRecoveryRouter({
    recovery: { async begin() {}, async complete() {} },
    googleProof: { async begin() {}, async complete() {} },
    googleRecoveryFrontendOrigin: "https://app.example.test",
    authenticateToken() {}, checkRateLimit: () => ({ allowed: true })
  });
  const res = {
    statusCode: 200, headers: {}, body: null,
    set(values) { Object.assign(this.headers, values); return this; },
    status(value) { this.statusCode = value; return this; },
    type() { return this; },
    send(value) { this.body = value; return this; }
  };
  routeHandler(router, "/google/callback", "get")({
    query: { code: "one-time-code", state: "s".repeat(48) }
  }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Cache-Control"], "no-store, max-age=0");
  assert.equal(res.headers["Referrer-Policy"], "no-referrer");
  assert.match(res.headers["Content-Security-Policy"], /default-src 'none'/);
  assert.ok(res.body.includes("https://app.example.test"));
  assert.match(res.body, /IRHCF_NCC_GOOGLE_RECOVERY/);
  assert.match(res.body, /one-time-code/);
});

test("Google callback rejects malformed state without relaying it as success", () => {
  const router = createNccDeviceRecoveryRouter({
    recovery: { async begin() {}, async complete() {} },
    googleProof: { async begin() {}, async complete() {} },
    googleRecoveryFrontendOrigin: "https://app.example.test",
    authenticateToken() {}, checkRateLimit: () => ({ allowed: true })
  });
  const res = {
    statusCode: 200, headers: {}, body: null,
    set(values) { Object.assign(this.headers, values); return this; },
    status(value) { this.statusCode = value; return this; },
    type() { return this; },
    send(value) { this.body = value; return this; }
  };
  routeHandler(router, "/google/callback", "get")({ query: { code: "code", state: "short" } }, res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body, /GOOGLE_CALLBACK_INVALID/);
  assert.doesNotMatch(res.body, /"code":"code"/);
});

test("Google callback configuration rejects untrusted origins", () => {
  assert.throws(() => createNccDeviceRecoveryRouter({
    recovery: { begin() {}, complete() {} },
    googleProof: { begin() {}, complete() {} },
    googleRecoveryFrontendOrigin: "https://attacker.example/path",
    authenticateToken() {}, checkRateLimit() {}
  }), /frontend origin/);
});


test("recovery code issuance requires explicit replacement confirmation", async () => {
  let issued = false;
  const router = createNccDeviceRecoveryRouter({
    recovery: { async begin() {}, async complete() {} },
    recoveryCodeVault: { async issue() { issued = true; return { codes: ["A".repeat(20)] }; } },
    authenticateToken() {}, checkRateLimit: () => ({ allowed: true })
  });
  const res = makeResponse();
  await routeHandler(router, "/codes/issue")({ user: { id: 44 }, body: {} }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, "NCC_RECOVERY_CODE_REPLACEMENT_CONFIRMATION_REQUIRED");
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.equal(issued, false);
});

test("recovery code issuance is authenticated, rate-limited, and returns codes once", async () => {
  let input;
  const router = createNccDeviceRecoveryRouter({
    recovery: { async begin() {}, async complete() {} },
    recoveryCodeVault: { async issue(value) {
      input = value;
      return { codes: ["0123456789ABCDEF0123", "ABCDEF0123456789ABCD"], count: 2 };
    } },
    authenticateToken() {}, checkRateLimit: () => ({ allowed: true })
  });
  const res = makeResponse();
  await routeHandler(router, "/codes/issue")({
    user: { id: 44 }, body: { confirmReplace: true }
  }, res);
  assert.deepEqual(input, { userId: 44 });
  assert.equal(res.statusCode, 201);
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.deepEqual(res.body.recoveryCodes, ["0123456789ABCDEF0123", "ABCDEF0123456789ABCD"]);
  assert.equal(res.body.displayOnce, true);
});

test("recovery code issuance hides vault failures", async () => {
  const router = createNccDeviceRecoveryRouter({
    recovery: { async begin() {}, async complete() {} },
    recoveryCodeVault: { async issue() { throw new Error("database credentials detail"); } },
    authenticateToken() {}, checkRateLimit: () => ({ allowed: true })
  });
  const res = makeResponse();
  await routeHandler(router, "/codes/issue")({
    user: { id: 44 }, body: { confirmReplace: true }
  }, res);
  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.body, { success: false, code: "NCC_RECOVERY_CODE_ISSUANCE_UNAVAILABLE" });
  assert.doesNotMatch(JSON.stringify(res.body), /database credentials/);
});

test("Google recovery browser accepts popup messages only from its popup and configured API origin", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const html = fs.readFileSync(path.join(__dirname, "../../friends.html"), "utf8");
  const start = html.indexOf("async function googleProof()");
  const end = html.indexOf("\n  start.addEventListener", start);
  assert.ok(start >= 0 && end > start, "Google recovery popup handler must exist");
  const source = html.slice(start, end);
  assert.match(source, /event\.source!==popup/);
  assert.match(source, /event\.origin!==API_ORIGIN/);
  assert.match(source, /event\.data\?\.type!==["']IRHCF_NCC_GOOGLE_RECOVERY["']/);
  assert.match(source, /typeof event\.data\.code===["']string["']/);
  assert.match(source, /typeof event\.data\.state===["']string["']/);
  assert.match(source, /window\.removeEventListener\(["']message["'],onMessage\)/);
});
