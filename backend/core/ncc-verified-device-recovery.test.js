"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {
  createNccVerifiedDeviceRecovery, normalizePublicJwk, verifyReplacementSignature,
  DEFAULT_COOLDOWN_SECONDS
} = require("./ncc-verified-device-recovery");

test("requires transaction-aware dependencies and server-side identity verifier", () => {
  assert.throws(() => createNccVerifiedDeviceRecovery(), /PostgreSQL pool/);
  assert.throws(() => createNccVerifiedDeviceRecovery({
    pool: { query() {}, connect() {} },
    recoveryCodeVault: { consumeWithClient() {} }
  }), /identity proof verifier/);
});

test("normalizes a P-256 public JWK and rejects private or malformed fields", () => {
  const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = pair.publicKey.export({ format: "jwk" });
  const normalized = normalizePublicJwk(jwk);
  assert.equal(normalized.kty, "EC");
  assert.equal(normalized.crv, "P-256");
  assert.deepEqual(Object.keys(normalized).sort(), ["crv", "ext", "kty", "key_ops", "x", "y"].sort());
  assert.throws(() => normalizePublicJwk({ ...jwk, d: "private-material" }), /valid P-256/);
});

test("replacement proof verifies only for the matching challenge and key", () => {
  const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = pair.publicKey.export({ format: "jwk" });
  const challenge = crypto.randomBytes(32).toString("base64url");
  const signature = crypto.sign("sha256", Buffer.from(challenge), {
    key: pair.privateKey, dsaEncoding: "ieee-p1363"
  }).toString("base64url");
  assert.equal(verifyReplacementSignature(jwk, challenge, signature), true);
  assert.equal(verifyReplacementSignature(jwk, challenge + "x", signature), false);
  assert.equal(verifyReplacementSignature(jwk, challenge, "invalid"), false);
});

test("uses a conservative default recovery cooldown", () => {
  assert.equal(DEFAULT_COOLDOWN_SECONDS, 86400);
});
