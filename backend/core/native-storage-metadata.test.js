"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeStorageMetadataRepository, ensureNativeStorageMetadataSchema } = require("./native-storage-metadata");

const object = {
  userId: 17,
  id: "8c2a35c7-3a7a-4c42-8a44-59b2edc8330f",
  storageKey: "9c2a35c7-3a7a-4c42-8a44-59b2edc8330f",
  name: "file.txt",
  contentType: "text/plain",
  logicalBytes: 20,
  storedBytes: 64,
  sha256: "a".repeat(64),
  keyId: "local-v1"
};

function mockPool({ usage = { file_count: "0", used_bytes: "0" }, insert = { rows: [{ id: object.id, storage_key: object.storageKey }] } } = {}) {
  const calls = [];
  const client = {
    async query(sql, params) {
      calls.push({ sql: String(sql).trim(), params });
      if (/SELECT COUNT\(\*\)/.test(sql)) return { rows: [usage] };
      if (/INSERT INTO native_storage_objects/.test(sql)) return insert;
      return { rows: [] };
    },
    release() { calls.push({ sql: "RELEASE" }); }
  };
  return {
    calls,
    async connect() { return client; },
    async query(sql, params) { calls.push({ sql: String(sql).trim(), params }); return { rows: [] }; }
  };
}

test("metadata schema is idempotently declared with account ownership and encrypted-only rows", async () => {
  const pool = mockPool();
  await ensureNativeStorageMetadataSchema(pool);
  assert.match(pool.calls[0].sql, /CREATE TABLE IF NOT EXISTS native_storage_objects/);
  assert.match(pool.calls[0].sql, /REFERENCES users\(id\) ON DELETE CASCADE/);
  assert.match(pool.calls[0].sql, /CHECK \(encrypted = TRUE\)/);
  assert.match(pool.calls[0].sql, /idx_native_storage_user_created/);
});

test("metadata creation locks the account and commits a quota-checked insert", async () => {
  const pool = mockPool();
  const repo = createNativeStorageMetadataRepository(pool, { userQuotaBytes: 1000, maxFilesPerUser: 5 });
  const result = await repo.create(object);
  assert.equal(result.id, object.id);
  assert.equal(result.storage_key, object.storageKey);
  const sql = pool.calls.map(x => x.sql);
  assert.ok(sql.indexOf("BEGIN") < sql.findIndex(x => x.includes("pg_advisory_xact_lock")));
  assert.ok(sql.findIndex(x => x.includes("pg_advisory_xact_lock")) < sql.findIndex(x => x.includes("SELECT COUNT(*)")));
  assert.ok(sql.some(x => x.includes("INSERT INTO native_storage_objects")));
  assert.ok(sql.includes("COMMIT"));
  assert.ok(sql.includes("RELEASE"));
});

test("metadata quota checks roll back before insert when account quota is exceeded", async () => {
  const pool = mockPool({ usage: { file_count: "1", used_bytes: "950" } });
  const repo = createNativeStorageMetadataRepository(pool, { userQuotaBytes: 1000, maxFilesPerUser: 5 });
  await assert.rejects(repo.create(object), { code: "N_STORAGE_QUOTA_EXCEEDED" });
  assert.ok(pool.calls.some(x => x.sql === "ROLLBACK"));
  assert.equal(pool.calls.some(x => x.sql.includes("INSERT INTO native_storage_objects")), false);
});

test("metadata repository scopes reads and deletes by authenticated user id", async () => {
  const pool = mockPool();
  const repo = createNativeStorageMetadataRepository(pool);
  await repo.get(17, object.id);
  await repo.markDeleted(17, object.id);
  const scoped = pool.calls.filter(x => x.params);
  assert.deepEqual(scoped.map(x => x.params.slice(0, 2)), [[17, object.id], [17, object.id]]);
  assert.match(scoped[0].sql, /user_id=\$1 AND id=\$2/);
  assert.match(scoped[1].sql, /user_id=\$1 AND id=\$2/);
});


test("metadata defaults legacy physical keys to the logical ID and exposes tombstones for recovery", async () => {
  const pool = mockPool();
  const repo = createNativeStorageMetadataRepository(pool);
  await repo.create({ ...object, storageKey: object.id });
  await repo.getIncludingDeleted(17, object.id);
  assert.ok(pool.calls.some(x => x.sql.includes("storage_key")));
  assert.ok(pool.calls.some(x => x.sql.includes("deleted_at") && x.sql.includes("LIMIT 1")));
});


test("metadata publication locks and validates the exact live upload lease", async () => {
  const calls = [];
  const pool = {
    async connect() {
      return {
        async query(sql, params) {
          calls.push({ sql: String(sql).trim(), params });
          if (/SELECT operation_id FROM native_storage_operations/.test(sql)) {
            return { rows: [{ operation_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }] };
          }
          if (/SELECT COUNT\(\*\)/.test(sql)) return { rows: [{ file_count: "0", used_bytes: "0" }] };
          if (/INSERT INTO native_storage_objects/.test(sql)) return { rows: [{ id: object.id, storage_key: object.storageKey }] };
          return { rows: [] };
        },
        release() {}
      };
    },
    async query() { return { rows: [] }; }
  };
  const repo = createNativeStorageMetadataRepository(pool);
  await repo.create({
    ...object,
    operationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    leaseOwner: "inline-upload:unit-test"
  });
  const fence = calls.find(call => call.sql.includes("SELECT operation_id FROM native_storage_operations"));
  assert.match(fence.sql, /lease_owner=\$4 AND lease_until > NOW\(\)/);
  assert.match(fence.sql, /state IN \('pending','active','failed'\)/);
  assert.match(fence.sql, /lease_owner=\$4 AND lease_until > NOW\(\)/);
  assert.deepEqual(fence.params, [
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", object.userId, object.id, "inline-upload:unit-test"
  ]);
});

test("transactional delete tombstone rejects stale lease owners before changing metadata", async () => {
  const calls = [];
  const pool = {
    async connect() {
      return {
        async query(sql, params) {
          calls.push({ sql: String(sql).trim(), params });
          if (/SELECT operation_id FROM native_storage_operations/.test(sql)) return { rows: [] };
          return { rows: [] };
        },
        release() {}
      };
    },
    async query() { return { rows: [] }; }
  };
  const repo = createNativeStorageMetadataRepository(pool);
  await assert.rejects(repo.markDeletedWithOperationLease({
    userId: object.userId,
    objectId: object.id,
    operationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    leaseOwner: "stale-worker"
  }), { code: "N_STORAGE_OPERATION_LEASE_LOST" });
  assert.ok(calls.some(call => call.sql === "ROLLBACK"));
  assert.equal(calls.some(call => call.sql.includes("UPDATE native_storage_objects SET deleted_at")), false);
});

test("transactional delete tombstone validates and locks the current lease in its transaction", async () => {
  const calls = [];
  const tombstone = { id: object.id, storage_key: object.storageKey, deleted_at: new Date().toISOString() };
  const pool = {
    async connect() {
      return {
        async query(sql, params) {
          calls.push({ sql: String(sql).trim(), params });
          if (/SELECT operation_id FROM native_storage_operations/.test(sql)) {
            return { rows: [{ operation_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }] };
          }
          if (/UPDATE native_storage_objects SET deleted_at/.test(sql)) return { rows: [tombstone] };
          return { rows: [] };
        },
        release() {}
      };
    },
    async query() { return { rows: [] }; }
  };
  const repo = createNativeStorageMetadataRepository(pool);
  const result = await repo.markDeletedWithOperationLease({
    userId: object.userId,
    objectId: object.id,
    operationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    leaseOwner: "current-worker"
  });
  assert.equal(result.storage_key, object.storageKey);
  const fence = calls.find(call => call.sql.includes("SELECT operation_id FROM native_storage_operations"));
  const update = calls.find(call => call.sql.includes("UPDATE native_storage_objects SET deleted_at"));
  assert.match(fence.sql, /operation_type='delete'/);
  assert.match(fence.sql, /state IN \('deleting','active','failed'\)/);
  assert.match(fence.sql, /lease_owner=\$4 AND lease_until > NOW\(\)/);
  assert.ok(calls.findIndex(call => call.sql === "BEGIN") < calls.indexOf(fence));
  assert.ok(calls.indexOf(fence) < calls.indexOf(update));
  assert.ok(calls.indexOf(update) < calls.findIndex(call => call.sql === "COMMIT"));
});

test("rejects invalid account IDs, object IDs, digests and encryption key IDs", async () => {
  const repo = createNativeStorageMetadataRepository(mockPool());
  await assert.rejects(repo.get(0, object.id), { code: "N_STORAGE_USER_INVALID" });
  await assert.rejects(repo.get(17, "../escape"), { code: "N_STORAGE_ID_INVALID" });
  await assert.rejects(repo.create({ ...object, sha256: "invalid" }), { code: "N_STORAGE_METADATA_INVALID" });
  await assert.rejects(repo.create({ ...object, keyId: "unsafe key id" }), { code: "N_STORAGE_METADATA_INVALID" });
});


test("metadata key rotation atomically switches immutable generations using compare-and-swap", async () => {
  const calls = [];
  const rotated = { ...object, storage_key: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", key_id: "new-v2", stored_bytes: 72 };
  const pool = {
    async connect() {
      return {
        async query(sql, params) {
          calls.push({ sql: String(sql).trim(), params });
          if (/SELECT stored_bytes FROM native_storage_objects/.test(sql)) return { rows: [{ stored_bytes: "48" }] };
          if (/SELECT COALESCE\(SUM\(stored_bytes\)/.test(sql)) return { rows: [{ used_bytes: "48" }] };
          if (/UPDATE native_storage_objects/.test(sql)) return { rows: [rotated] };
          return { rows: [] };
        },
        release() { calls.push({ sql: "RELEASE" }); }
      };
    },
    async query() { return { rows: [] }; }
  };
  const repo = createNativeStorageMetadataRepository(pool);
  const result = await repo.updateEncryptionGeneration({
    userId: object.userId,
    objectId: object.id,
    expectedStorageKey: object.storageKey,
    storageKey: rotated.storage_key,
    keyId: "new-v2",
    storedBytes: 72,
    sha256: "b".repeat(64)
  });
  assert.equal(result.key_id, "new-v2");
  const update = calls.find(call => call.sql.includes("UPDATE native_storage_objects"));
  assert.match(update.sql, /storage_key=\$4, key_id=\$5, stored_bytes=\$6, sha256=\$7/);
  assert.match(update.sql, /storage_key=\$3 AND deleted_at IS NULL/);
  assert.deepEqual(update.params, [object.userId, object.id, object.storageKey, rotated.storage_key, "new-v2", 72, "b".repeat(64)]);
  assert.ok(calls.findIndex(call => call.sql === "BEGIN") < calls.indexOf(update));
  assert.ok(calls.indexOf(update) < calls.findIndex(call => call.sql === "COMMIT"));
});


test("metadata key rotation refuses a ciphertext generation that exceeds the account quota", async () => {
  const calls = [];
  const pool = {
    async connect() {
      return {
        async query(sql, params) {
          calls.push({ sql: String(sql).trim(), params });
          if (/SELECT stored_bytes FROM native_storage_objects/.test(sql)) return { rows: [{ stored_bytes: "48" }] };
          if (/SELECT COALESCE\(SUM\(stored_bytes\)/.test(sql)) return { rows: [{ used_bytes: "95" }] };
          if (/UPDATE native_storage_objects/.test(sql)) throw new Error("update must not execute");
          return { rows: [] };
        },
        release() {}
      };
    },
    async query() { return { rows: [] }; }
  };
  const repo = createNativeStorageMetadataRepository(pool, { userQuotaBytes: 100 });
  await assert.rejects(repo.updateEncryptionGeneration({
    userId: object.userId,
    objectId: object.id,
    expectedStorageKey: object.storageKey,
    storageKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    keyId: "new-v2",
    storedBytes: 70,
    sha256: "c".repeat(64)
  }), { code: "N_STORAGE_QUOTA_EXCEEDED" });
  assert.equal(calls.some(call => call.sql.includes("UPDATE native_storage_objects")), false);
  assert.ok(calls.some(call => call.sql === "ROLLBACK"));
});


test("metadata key usage reports active object counts and stored bytes by key ID", async () => {
  const pool = {
    async query(sql, params) {
      assert.match(String(sql), /GROUP BY key_id/);
      assert.match(String(sql), /deleted_at IS NULL/);
      assert.deepEqual(params, [object.userId]);
      return { rows: [
        { key_id: "new-v2", object_count: "3", stored_bytes: "120" },
        { key_id: "old-v1", object_count: "1", stored_bytes: "48" }
      ] };
    },
    async connect() { throw new Error("not used"); }
  };
  const repo = createNativeStorageMetadataRepository(pool);
  assert.deepEqual(await repo.keyUsage(object.userId), [
    { keyId: "new-v2", objectCount: 3, storedBytes: 120 },
    { keyId: "old-v1", objectCount: 1, storedBytes: 48 }
  ]);
});
