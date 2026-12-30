"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeRecoveryCodeVault, normalizeCode } = require("./native-recovery-code-vault");

function fakePool() {
  const inserts = [];
  const updates = [];
  const clientCalls = [];
  const client = {
    async query(sql, params) { clientCalls.push({ sql, params }); if (/INSERT INTO irhcf_recovery_codes/.test(sql)) inserts.push(params); return { rows: [] }; },
    release() { clientCalls.push({ sql: "RELEASE" }); }
  };
  return {
    inserts, updates, clientCalls,
    async connect() { return client; },
    async query(sql, params) {
      updates.push({ sql, params });
      if (/RETURNING id/.test(sql)) return { rows: [{ id: "used-once" }] };
      return { rows: [] };
    }
  };
}
const keyring = { deriveKey(purpose) { assert.equal(purpose, "service-auth"); return Buffer.alloc(32, 7); } };

test("issues high-entropy one-time codes and stores only keyed digests", async () => {
  const pool = fakePool();
  const vault = createNativeRecoveryCodeVault({ pool, keyring });
  const result = await vault.issue({ userId: 42, count: 4 });
  assert.equal(result.codes.length, 4);
  assert.equal(new Set(result.codes).size, 4);
  assert.ok(result.codes.every(code => /^[A-F0-9]{20}$/.test(code)));
  assert.equal(pool.inserts.length, 4);
  assert.ok(pool.inserts.every(params => params[2] !== result.codes[0]));
  assert.ok(pool.clientCalls.some(call => call.sql === "COMMIT"));
  assert.ok(pool.clientCalls.some(call => call.sql === "RELEASE"));
});

test("revokes prior unused codes before issuing replacements in one transaction", async () => {
  const pool = fakePool();
  const vault = createNativeRecoveryCodeVault({ pool, keyring });
  await vault.issue({ userId: 9, count: 2 });
  const sql = pool.clientCalls.map(call => call.sql).join("\n");
  assert.ok(sql.indexOf("BEGIN") < sql.indexOf("UPDATE irhcf_recovery_codes"));
  assert.ok(sql.indexOf("UPDATE irhcf_recovery_codes") < sql.indexOf("INSERT INTO irhcf_recovery_codes"));
  assert.ok(sql.includes("COMMIT"));
});

test("consumes a code using a conditional atomic update", async () => {
  const pool = fakePool();
  const vault = createNativeRecoveryCodeVault({ pool, keyring });
  assert.equal(await vault.consume({ userId: 3, code: "aabbccddeeff00112233" }), true);
  assert.match(pool.updates[0].sql, /consumed_at IS NULL AND revoked_at IS NULL/);
  assert.equal(pool.updates[0].params[1].length, 64);
  assert.match(pool.updates[0].params[1], /^[a-f0-9]{64}$/i);
  assert.notEqual(pool.updates[0].params[1], "AABBCCDDEEFF00112233");
});


test("consumes a recovery code through a caller-owned transaction client", async () => {
  const pool = fakePool();
  const vault = createNativeRecoveryCodeVault({ pool, keyring });
  const calls = [];
  const tx = { async query(sql, params) { calls.push({ sql, params }); return { rows: [{ id: "used-once" }] }; } };
  assert.equal(await vault.consumeWithClient(tx, { userId: 8, code: "AABBCCDDEEFF00112233" }), true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /consumed_at IS NULL AND revoked_at IS NULL/);
  assert.equal(pool.updates.length, 0);
});

test("rejects malformed codes without querying the database", async () => {
  const pool = fakePool();
  const vault = createNativeRecoveryCodeVault({ pool, keyring });
  assert.equal(await vault.consume({ userId: 3, code: "not-a-recovery-code" }), false);
  assert.equal(pool.updates.length, 0);
});

test("normalizes grouped codes and validates count bounds", async () => {
  assert.equal(normalizeCode("aabb-ccdd eeff-0011 2233"), "AABBCCDDEEFF00112233");
  const vault = createNativeRecoveryCodeVault({ pool: fakePool(), keyring });
  await assert.rejects(() => vault.issue({ userId: 3, count: 0 }), RangeError);
});


test("serializes concurrent code-set replacement with a per-user transaction lock", async () => {
  const pool = fakePool();
  const vault = createNativeRecoveryCodeVault({ pool, keyring });
  await vault.issue({ userId: 77, count: 1 });
  const lockIndex = pool.clientCalls.findIndex(call => /pg_advisory_xact_lock/.test(call.sql));
  const revokeIndex = pool.clientCalls.findIndex(call => /UPDATE irhcf_recovery_codes/.test(call.sql));
  const insertIndex = pool.clientCalls.findIndex(call => /INSERT INTO irhcf_recovery_codes/.test(call.sql));
  assert.ok(lockIndex > pool.clientCalls.findIndex(call => call.sql === "BEGIN"));
  assert.ok(lockIndex < revokeIndex);
  assert.ok(revokeIndex < insertIndex);
  assert.deepEqual(pool.clientCalls[lockIndex].params, [741924, 77]);
});
