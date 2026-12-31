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

test("complete atomically consumes recovery code and replaces the revoked binding with the verified new device", async () => {
  const oldDeviceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const newDeviceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const requestId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = pair.publicKey.export({ format: "jwk" });
  const challenge = crypto.randomBytes(32).toString("base64url");
  const signature = crypto.sign("sha256", Buffer.from(challenge), {
    key: pair.privateKey, dsaEncoding: "ieee-p1363"
  }).toString("base64url");
  const now = new Date("2026-12-31T12:00:00.000Z");
  const calls = [];
  const client = {
    async query(sql, params) {
      const statement = String(sql).replace(/\s+/g, " ").trim();
      calls.push({ sql: statement, params });
      if (statement.includes("SELECT * FROM ncc_device_recovery_requests")) {
        return { rows: [{
          id: requestId, user_id: 9, replacement_device_id: newDeviceId,
          replacement_public_key_jwk: jwk,
          challenge_hash: crypto.createHash("sha256").update(challenge).digest("hex"),
          recover_after: new Date(now.getTime() - 1000),
          expires_at: new Date(now.getTime() + 86400000)
        }] };
      }
      if (statement.includes("SELECT device_id,status FROM ncc_device_bindings")) {
        return { rows: [{ device_id: oldDeviceId, status: "revoked" }] };
      }
      return { rows: [] };
    },
    release() { calls.push({ sql: "RELEASE" }); }
  };
  const pool = {
    async query() { throw new Error("completion must use one transaction client"); },
    async connect() { return client; }
  };
  const recovery = createNccVerifiedDeviceRecovery({
    pool,
    recoveryCodeVault: {
      async consumeWithClient(tx, input) {
        assert.equal(tx, client);
        assert.equal(input.userId, 9);
        assert.equal(input.code, "one-time-recovery-code");
        calls.push({ sql: "CONSUME_RECOVERY_CODE" });
        return true;
      }
    },
    verifyIdentityProof: async ({ userId, recoveryRequestId: rid }) => userId === 9 && rid === requestId,
    clock: () => now
  });

  const result = await recovery.complete({
    userId: 9, requestId, challenge, signature,
    recoveryCode: "one-time-recovery-code", identityProof: { verified: true }
  });

  assert.deepEqual(result, { success: true, deviceId: newDeviceId, oldDeviceRevoked: true });
  assert.equal(calls[0].sql, "BEGIN");
  assert.ok(calls.some(x => x.sql.includes("SELECT * FROM ncc_device_recovery_requests") && /FOR UPDATE/.test(x.sql)));
  assert.ok(calls.some(x => x.sql.includes("SELECT device_id,status FROM ncc_device_bindings") && /FOR UPDATE/.test(x.sql)));
  assert.ok(calls.some(x => x.sql === "CONSUME_RECOVERY_CODE"));
  assert.ok(calls.some(x => x.sql.includes("UPDATE ncc_device_bindings SET status='revoked'")));
  const replace = calls.find(x => x.sql.includes("INSERT INTO ncc_device_bindings"));
  assert.ok(replace);
  assert.match(replace.sql, /ON CONFLICT\(user_id\) DO UPDATE SET device_id=EXCLUDED.device_id/);
  assert.ok(calls.some(x => x.sql.includes("UPDATE ncc_device_recovery_requests SET completed_at")));
  assert.ok(calls.some(x => x.sql.includes("INSERT INTO ncc_device_recovery_audit")));
  assert.equal(calls[calls.length - 2].sql, "COMMIT");
  assert.equal(calls[calls.length - 1].sql, "RELEASE");
});

test("rolls back recovery-code consumption when replacement binding write fails", async () => {
  const oldDeviceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const newDeviceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const requestId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = pair.publicKey.export({ format: "jwk" });
  const challenge = crypto.randomBytes(32).toString("base64url");
  const signature = crypto.sign("sha256", Buffer.from(challenge), {
    key: pair.privateKey, dsaEncoding: "ieee-p1363"
  }).toString("base64url");
  const now = new Date("2026-12-31T12:00:00.000Z");
  const calls = [];
  const client = {
    async query(sql) {
      const statement = String(sql).replace(/\s+/g, " ").trim();
      calls.push(statement);
      if (statement.includes("SELECT * FROM ncc_device_recovery_requests")) {
        return { rows: [{
          id: requestId, replacement_device_id: newDeviceId, replacement_public_key_jwk: jwk,
          challenge_hash: crypto.createHash("sha256").update(challenge).digest("hex"),
          recover_after: new Date(now.getTime() - 1000),
          expires_at: new Date(now.getTime() + 86400000)
        }] };
      }
      if (statement.includes("SELECT device_id,status FROM ncc_device_bindings")) {
        return { rows: [{ device_id: oldDeviceId, status: "revoked" }] };
      }
      if (statement.includes("INSERT INTO ncc_device_bindings")) {
        throw new Error("simulated binding write failure");
      }
      return { rows: [] };
    },
    release() { calls.push("RELEASE"); }
  };
  let recoveryCodeConsumed = false;
  const recovery = createNccVerifiedDeviceRecovery({
    pool: { async query() { throw new Error("must use transaction client"); }, async connect() { return client; } },
    recoveryCodeVault: {
      async consumeWithClient(tx) {
        assert.equal(tx, client);
        recoveryCodeConsumed = true;
        calls.push("CONSUME_RECOVERY_CODE");
        return true;
      }
    },
    verifyIdentityProof: async () => true,
    clock: () => now
  });
  await assert.rejects(recovery.complete({
    userId: 9, requestId, challenge, signature,
    recoveryCode: "one-time-recovery-code", identityProof: { method: "password" }
  }), /simulated binding write failure/);
  assert.equal(recoveryCodeConsumed, true);
  assert.equal(calls[0], "BEGIN");
  assert.ok(calls.includes("CONSUME_RECOVERY_CODE"));
  assert.ok(calls.includes("ROLLBACK"));
  assert.equal(calls.includes("COMMIT"), false);
  assert.equal(calls[calls.length - 1], "RELEASE");
});
