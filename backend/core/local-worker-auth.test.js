"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createPhoneWorkerCredential,
  hashPhoneWorkerCredential,
  verifyPhoneWorkerCredential,
  readBearerCredential
} = require("./local-worker-auth");

test("phone worker credential is random, prefixed, and stored as a one-way hash", () => {
  const first = createPhoneWorkerCredential();
  const second = createPhoneWorkerCredential();
  assert.match(first.token, /^irhcf_phone_v1_[A-Za-z0-9_-]{40,64}$/);
  assert.notEqual(first.token, second.token);
  assert.equal(first.tokenHash, hashPhoneWorkerCredential(first.token));
  assert.notEqual(first.tokenHash, first.token);
  assert.equal(verifyPhoneWorkerCredential(first.token, first.tokenHash), true);
});

test("phone worker credential verification rejects wrong tokens and malformed hashes", () => {
  const credential = createPhoneWorkerCredential();
  assert.equal(verifyPhoneWorkerCredential("wrong", credential.tokenHash), false);
  assert.equal(verifyPhoneWorkerCredential(credential.token, "not-a-hash"), false);
  assert.equal(verifyPhoneWorkerCredential(null, credential.tokenHash), false);
});

test("bearer parser accepts only the dedicated phone worker credential format", () => {
  const credential = createPhoneWorkerCredential();
  assert.equal(readBearerCredential("Bearer " + credential.token), credential.token);
  assert.equal(readBearerCredential("bearer " + credential.token), null);
  assert.equal(readBearerCredential("Bearer user-jwt-token"), null);
  assert.equal(readBearerCredential(undefined), null);
});
