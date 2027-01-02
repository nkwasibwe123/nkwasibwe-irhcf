"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {
  canonicalRequest, requestBodyHash, verifyDeviceRequestSignature, isPublicP256Jwk
} = require("./ncc-device-proof-crypto");

function makeSignedRequest(pair, overrides = {}) {
  const rawBody = overrides.rawBody ?? Buffer.from('{"message":"hello"}', "utf8");
  const request = {
    method: overrides.method ?? "POST",
    path: overrides.path ?? "/api/social/messages?after=10&limit=20",
    timestamp: overrides.timestamp ?? String(Date.now()),
    nonce: overrides.nonce ?? crypto.randomBytes(24).toString("base64url"),
    bodyHash: requestBodyHash(rawBody)
  };
  const signature = crypto.sign("sha256",
    Buffer.from(canonicalRequest(request), "utf8"),
    { key: pair.privateKey, dsaEncoding: "ieee-p1363" }
  ).toString("base64url");
  return { ...request, rawBody, signature };
}

test("verifies a fresh P-256 signature over exact method, request target and raw body hash", () => {
  const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = pair.publicKey.export({ format: "jwk" });
  const proof = makeSignedRequest(pair);
  assert.equal(isPublicP256Jwk(jwk), true);
  assert.equal(verifyDeviceRequestSignature({ publicKeyJwk: jwk, ...proof }), true);
});

test("rejects request-target, method, body and timestamp tampering", () => {
  const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = pair.publicKey.export({ format: "jwk" });
  const proof = makeSignedRequest(pair);
  assert.equal(verifyDeviceRequestSignature({ publicKeyJwk: jwk, ...proof, path: proof.path + "&admin=true" }), false);
  assert.equal(verifyDeviceRequestSignature({ publicKeyJwk: jwk, ...proof, method: "GET" }), false);
  assert.equal(verifyDeviceRequestSignature({
    publicKeyJwk: jwk, ...proof, bodyHash: requestBodyHash(Buffer.from('{"message":"changed"}'))
  }), false);
  assert.equal(verifyDeviceRequestSignature({
    publicKeyJwk: jwk, ...proof, timestamp: String(Date.now() - 10 * 60 * 1000)
  }), false);
});

test("hashes the exact supplied body bytes and refuses reconstructed objects", () => {
  const bytes = Buffer.from('{ "x": 1 }', "utf8");
  assert.equal(requestBodyHash(bytes), crypto.createHash("sha256").update(bytes).digest("hex"));
  assert.throws(() => requestBodyHash({ x: 1 }), /exact raw request-body bytes/);
});

test("rejects private, non-P-256 and malformed public JWKs", () => {
  const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = pair.publicKey.export({ format: "jwk" });
  assert.equal(isPublicP256Jwk({ ...jwk, d: "must-not-be-here" }), false);
  assert.equal(isPublicP256Jwk({ ...jwk, crv: "P-384" }), false);
  assert.equal(isPublicP256Jwk({ ...jwk, x: "short" }), false);
  assert.equal(isPublicP256Jwk(null), false);
});

test("rejects malformed nonce, timestamp and signature encodings", () => {
  const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = pair.publicKey.export({ format: "jwk" });
  const proof = makeSignedRequest(pair);
  assert.throws(() => canonicalRequest({ ...proof, nonce: "tiny" }), /nonce is malformed/);
  assert.throws(() => canonicalRequest({ ...proof, timestamp: "123" }), /13-digit/);
  assert.equal(verifyDeviceRequestSignature({ publicKeyJwk: jwk, ...proof, signature: "not-a-signature" }), false);
});
