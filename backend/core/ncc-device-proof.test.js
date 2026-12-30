"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {
  createNccDeviceProofMiddleware, canonicalRequest, verifyDeviceRequestSignature, cleanupExpiredNccDeviceNonces
} = require("./ncc-device-proof");

function signed(pair, options = {}) {
  const timestamp = String(options.timestamp ?? Date.now());
  const nonce = options.nonce ?? crypto.randomBytes(24).toString("base64url");
  const method = options.method ?? "POST";
  const path = options.path ?? "/api/payments/nkwasibwe-pay/ncc/card";
  const bodyHash = options.bodyHash ?? crypto.createHash("sha256").update(options.body ?? "", "utf8").digest("hex");
  const message = canonicalRequest({ method, path, timestamp, nonce, bodyHash });
  const signature = crypto.sign("sha256", Buffer.from(message), {
    key: pair.privateKey, dsaEncoding: "ieee-p1363"
  }).toString("base64url");
  return { timestamp, nonce, method, path, bodyHash, signature };
}

test("accepts only a valid, fresh P-256 signature", () => {
  const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicKeyJwk = pair.publicKey.export({ format: "jwk" });
  const proof = signed(pair);
  assert.equal(verifyDeviceRequestSignature({ publicKeyJwk, ...proof }), true);
  assert.equal(verifyDeviceRequestSignature({ publicKeyJwk, ...proof, path: proof.path + "?changed=1" }), false);
  assert.equal(verifyDeviceRequestSignature({ publicKeyJwk, ...proof, timestamp: String(Date.now() - 600000) }), false);
});

test("rejects malformed signatures, nonces and invalid public keys", () => {
  assert.equal(verifyDeviceRequestSignature({ publicKeyJwk: {}, method: "GET", path: "/", timestamp: Date.now(), nonce: "bad", signature: "bad" }), false);
});

test("middleware fails closed without authenticated user or active device proof", async () => {
  const middleware = createNccDeviceProofMiddleware({ pool: { async query() { throw new Error("must not query"); } } });
  const responses = [];
  const res = { status(code) { responses.push(code); return this; }, json(value) { responses.push(value.code); return this; }, setHeader() {} };
  await middleware({ user: null, get: () => "" }, res, () => assert.fail("next must not run"));
  assert.deepEqual(responses, [401, "NCC_AUTH_REQUIRED"]);
});

test("middleware rejects invalid device signatures and never calls next", async () => {
  const middleware = createNccDeviceProofMiddleware({ pool: { async query() { return { rows: [{ device_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", status: "active", public_key_jwk: {} }] }; } } });
  const headers = {
    "X-NCC-Device-ID": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    "X-NCC-Timestamp": String(Date.now()),
    "X-NCC-Nonce": crypto.randomBytes(24).toString("base64url"),
    "X-NCC-Signature": crypto.randomBytes(64).toString("base64url")
  };
  const responses = [];
  const req = { user: { id: 1 }, method: "GET", originalUrl: "/api/test", get: name => headers[name] || "" };
  const res = { status(code) { responses.push(code); return this; }, json(value) { responses.push(value.code); return this; }, setHeader() {} };
  await middleware(req, res, () => assert.fail("next must not run"));
  assert.deepEqual(responses, [401, "NCC_DEVICE_PROOF_INVALID"]);
});

test("stores nonce after proof validation and rejects replay atomically", async () => {
  const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicKeyJwk = pair.publicKey.export({ format: "jwk" });
  const proof = signed(pair);
  const calls = [];
  let nonceUsed = false;
  const pool = { async query(sql, params) {
    calls.push(sql);
    if (/SELECT device_id,status,public_key_jwk/.test(sql)) { assert.equal(params.length, 1); return { rows: [{ device_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", status: "active", public_key_jwk: publicKeyJwk }] }; }
    if (/INSERT INTO ncc_device_request_nonces/.test(sql)) {
      if (nonceUsed) return { rows: [] };
      nonceUsed = true;
      return { rows: [{ nonce_hash: "ok" }] };
    }
    throw new Error("unexpected query");
  } };
  const middleware = createNccDeviceProofMiddleware({ pool });
  const headers = {
    "X-NCC-Device-ID": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    "X-NCC-Timestamp": proof.timestamp, "X-NCC-Nonce": proof.nonce, "X-NCC-Signature": proof.signature
  };
  const req = { user: { id: 1 }, method: proof.method, originalUrl: proof.path, get: name => headers[name] || "" };
  function response() {
    const state = { statusCode: 200, body: null, headers: {} };
    return { state, status(code) { state.statusCode = code; return this; }, json(value) { state.body = value; return this; }, setHeader(k,v) { state.headers[k]=v; } };
  }
  const first = response(); let nextCount = 0;
  await middleware(req, first, () => { nextCount++; });
  assert.equal(nextCount, 1);
  const second = response();
  await middleware(req, second, () => { nextCount++; });
  assert.equal(second.state.statusCode, 409);
  assert.equal(second.state.body.code, "NCC_DEVICE_REQUEST_REPLAYED");
  assert.equal(nextCount, 1);
  assert.equal(calls.length, 4);
});

test("database failure is fail-closed", async () => {
  const middleware = createNccDeviceProofMiddleware({ pool: { async query() { throw new Error("offline"); } } });
  const headers = { "X-NCC-Device-ID": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
  const req = { user: { id: 1 }, get: name => headers[name] || "" };
  const state = { statusCode: 200 };
  const res = { status(code) { state.statusCode=code; return this; }, json(value) { state.body=value; return this; }, setHeader() {} };
  await middleware(req,res,()=>assert.fail("must fail closed"));
  assert.equal(state.statusCode,503);
  assert.equal(state.body.code,"NCC_DEVICE_PROOF_UNAVAILABLE");
});

test("revoked binding cannot fall through to the unbound bootstrap path", async () => {
  const middleware = createNccDeviceProofMiddleware({
    allowUnboundForBootstrap: true,
    pool: { async query() { return { rows: [{ device_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", status: "revoked", public_key_jwk: {} }] }; } }
  });
  const headers = { "X-NCC-Device-ID": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
  const state = { statusCode: 200 };
  const res = { status(code) { state.statusCode=code; return this; }, json(value) { state.body=value; return this; }, setHeader() {} };
  await middleware({ user: { id: 1 }, get: name => headers[name] || "" }, res, () => assert.fail("revoked binding must not pass"));
  assert.equal(state.statusCode, 401);
  assert.equal(state.body.code, "NCC_DEVICE_PROOF_INVALID");
});

test("bootstrap passes only when no device binding exists and no device id is supplied", async () => {
  const middleware = createNccDeviceProofMiddleware({
    allowUnboundForBootstrap: true,
    pool: { async query(sql, params) { assert.equal(params.length, 1); return { rows: [] }; } }
  });
  const state = { statusCode: 200, headers: {} };
  const res = { status(code) { state.statusCode=code; return this; }, json(value) { state.body=value; return this; }, setHeader(k,v) { state.headers[k]=v; } };
  let called = false;
  await middleware({ user: { id: 1 }, get: () => "" }, res, () => { called=true; });
  assert.equal(called, true);
  assert.equal(state.headers["Cache-Control"], "no-store");
});

test("signed request body is covered by the device signature", () => {
  const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicKeyJwk = pair.publicKey.export({ format: "jwk" });
  const proof = signed(pair, { body: JSON.stringify({ amount: 10 }) });
  assert.equal(verifyDeviceRequestSignature({ publicKeyJwk, ...proof }), true);
  const changedBodyHash = crypto.createHash("sha256").update(JSON.stringify({ amount: 11 })).digest("hex");
  assert.equal(verifyDeviceRequestSignature({ publicKeyJwk, ...proof, bodyHash: changedBodyHash }), false);
});


test("expired nonce cleanup is bounded and returns deleted row count", async () => {
  let captured;
  const pool = { async query(sql, params) {
    captured = { sql, params };
    return { rows: [{ nonce_hash: "a" }, { nonce_hash: "b" }] };
  } };
  assert.equal(await cleanupExpiredNccDeviceNonces(pool, { limit: 2 }), 2);
  assert.deepEqual(captured.params, [2]);
  assert.match(captured.sql, /expires_at <= CURRENT_TIMESTAMP/);
  assert.match(captured.sql, /FOR UPDATE SKIP LOCKED/);
  assert.match(captured.sql, /LIMIT \$1/);
});

test("expired nonce cleanup rejects unsafe batch sizes", async () => {
  await assert.rejects(() => cleanupExpiredNccDeviceNonces({ query() {} }, { limit: 0 }), /between 1 and 5000/);
  await assert.rejects(() => cleanupExpiredNccDeviceNonces({ query() {} }, { limit: 5001 }), /between 1 and 5000/);
});
