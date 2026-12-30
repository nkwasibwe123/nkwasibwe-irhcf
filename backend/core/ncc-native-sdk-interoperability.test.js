"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const vector = require("../../sdks/ncc-native/protocol-vectors/ncc-p256-request-v1.json");
const {
  canonicalRequest,
  verifyDeviceRequestSignature
} = require("./ncc-device-proof");

test("NCC native SDK interoperability vector matches backend canonicalization", () => {
  const body = Buffer.from(vector.bodyUtf8, "utf8");
  const bodyHash = crypto.createHash("sha256").update(body).digest("hex");
  assert.equal(bodyHash, vector.bodySha256);

  const canonical = canonicalRequest({
    method: vector.method,
    path: vector.requestTarget,
    timestamp: vector.timestamp,
    nonce: vector.nonce,
    bodyHash
  });
  assert.equal(canonical, vector.canonicalUtf8);

  assert.equal(verifyDeviceRequestSignature({
    publicKeyJwk: vector.publicKeyJwk,
    method: vector.method,
    path: vector.requestTarget,
    timestamp: vector.timestamp,
    nonce: vector.nonce,
    bodyHash,
    signature: vector.signatureP1363Base64Url,
    now: Number(vector.timestamp)
  }), true);
});

test("NCC native SDK interoperability vector rejects changed request target", () => {
  const bodyHash = crypto.createHash("sha256").update(vector.bodyUtf8, "utf8").digest("hex");
  assert.equal(verifyDeviceRequestSignature({
    publicKeyJwk: vector.publicKeyJwk,
    method: vector.method,
    path: vector.requestTarget + "&tampered=1",
    timestamp: vector.timestamp,
    nonce: vector.nonce,
    bodyHash,
    signature: vector.signatureP1363Base64Url,
    now: Number(vector.timestamp)
  }), false);
});

test("NCC native SDK interoperability vector rejects changed body", () => {
  const bodyHash = crypto.createHash("sha256").update(vector.bodyUtf8 + " ", "utf8").digest("hex");
  assert.equal(verifyDeviceRequestSignature({
    publicKeyJwk: vector.publicKeyJwk,
    method: vector.method,
    path: vector.requestTarget,
    timestamp: vector.timestamp,
    nonce: vector.nonce,
    bodyHash,
    signature: vector.signatureP1363Base64Url,
    now: Number(vector.timestamp)
  }), false);
});
