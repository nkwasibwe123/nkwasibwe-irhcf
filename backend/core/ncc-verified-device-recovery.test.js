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


test("begin serializes replacement requests and commits cancellation plus insert atomically", async () => {
  const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = pair.publicKey.export({ format: "jwk" });
  const calls = [];
  const client = {
    async query(sql, params) {
      calls.push({ sql: String(sql), params });
      if (/SELECT device_id,status FROM ncc_device_bindings/.test(sql)) {
        return { rows: [{ device_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", status: "active" }] };
      }
      return { rows: [] };
    },
    release() { calls.push({ sql: "RELEASE" }); }
  };
  const pool = { async query() { throw new Error("begin must use transaction client"); }, async connect() { return client; } };
  const recovery = createNccVerifiedDeviceRecovery({
    pool,
    recoveryCodeVault: { async consumeWithClient() { return true; } },
    verifyIdentityProof: async () => true,
    cooldownSeconds: 3600
  });
  const result = await recovery.begin({
    userId: 7,
    replacementDeviceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    publicKeyJwk: jwk
  });
  assert.ok(result.requestId);
  assert.equal(calls[0].sql, "BEGIN");
  assert.match(calls[1].sql, /pg_advisory_xact_lock/);
  assert.match(calls[2].sql, /SELECT device_id,status FROM ncc_device_bindings/);
  assert.match(calls[3].sql, /UPDATE ncc_device_recovery_requests/);
  assert.match(calls[4].sql, /INSERT INTO ncc_device_recovery_requests/);
  assert.equal(calls[5].sql, "COMMIT");
  assert.equal(calls[6].sql, "RELEASE");
});
