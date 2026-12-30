"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createNativeFileStorage } = require("./native-file-storage");
const { createNativeStorageEncryption } = require("./native-storage-encryption");
const { createEncryptedNativeFileStorage } = require("./native-encrypted-file-storage");
const { createNativeStorageService } = require("./native-storage-service");

function memoryMetadata() {
  const rows = new Map();
  return {
    rows,
    async create(input) {
      const row = { id: input.id, user_id: input.userId, display_name: input.name,
        content_type: input.contentType, logical_bytes: input.logicalBytes,
        stored_bytes: input.storedBytes, sha256: input.sha256, encrypted: true,
        key_id: input.keyId, storage_key: input.storageKey || input.id, created_at: new Date().toISOString() };
      rows.set(row.id, row);
      return row;
    },
    async get(userId, id) {
      const row = rows.get(id);
      return row && row.user_id === userId && !row.deleted_at ? row : null;
    },
    async list(userId, { limit = 100 } = {}) {
      return [...rows.values()].filter(row => row.user_id === userId && !row.deleted_at).slice(0, limit);
    },
    async listByKeyId(userId, keyId, { limit = 25, afterCreatedAt = null, afterId = null } = {}) {
      const filtered = [...rows.values()].filter(row => row.user_id === userId &&
        !row.deleted_at && row.key_id === keyId &&
        (!afterCreatedAt || row.created_at > afterCreatedAt ||
          (row.created_at === afterCreatedAt && row.id > afterId)))
        .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
      return { rows: filtered.slice(0, limit), hasMore: filtered.length > limit };
    },
    async getIncludingDeleted(userId, id) {
      const row = rows.get(id);
      return row && row.user_id === userId ? row : null;
    },
    async markDeleted(userId, id) {
      const row = rows.get(id);
      if (!row || row.user_id !== userId) return false;
      row.deleted_at = new Date().toISOString();
      return true;
    },
    async updateEncryptionGeneration({ userId, objectId, expectedStorageKey, storageKey, keyId, storedBytes, sha256 }) {
      const row = rows.get(objectId);
      if (!row || row.user_id !== userId || row.deleted_at ||
          (row.storage_key || row.id) !== expectedStorageKey) return null;
      row.storage_key = storageKey;
      row.key_id = keyId;
      row.stored_bytes = storedBytes;
      row.sha256 = sha256;
      return row;
    },
    async markDeletedWithOperationLease({ userId, objectId, operationId, leaseOwner }) {
      if (!operationId || !leaseOwner) {
        const error = new Error("Delete lease is no longer authoritative.");
        error.code = "N_STORAGE_OPERATION_LEASE_LOST";
        throw error;
      }
      const row = rows.get(objectId);
      if (!row || row.user_id !== userId) return null;
      row.deleted_at = row.deleted_at || new Date().toISOString();
      return row;
    },
    async usage(userId) {
      const items = [...rows.values()].filter(row => row.user_id === userId);
      return { fileCount: items.length, logicalBytes: items.reduce((n, x) => n + Number(x.logical_bytes), 0),
        storedBytes: items.reduce((n, x) => n + Number(x.stored_bytes), 0) };
    }
  };
}

function memoryOperations() {
  const rows = new Map();
  return {
    rows,
    async create(input) {
      const key = input.userId + ":" + input.objectId + ":" + input.operationType;
      if (rows.has(key)) return rows.get(key);
      const row = { ...input, operation_id: input.operationId,
        state: input.operationType === "upload" ? "pending" : "deleting",
        lease_owner: input.leaseOwner || null };
      rows.set(key, row);
      return row;
    },
    async renewLease(id, owner, leaseMs) {
      const row = [...rows.values()].find(item => item.operation_id === id);
      if (!row || row.lease_owner !== owner) return false;
      row.leaseMs = leaseMs;
      return true;
    },
    async reserveInline(id, owner) {
      const row = [...rows.values()].find(item => item.operation_id === id);
      if (!row || !["pending", "deleting", "failed"].includes(row.state)) return null;
      if (row.lease_owner && row.lease_owner !== owner) return null;
      row.lease_owner = owner;
      return row;
    },
    async transition(id, expected, next, owner, code = null) {
      const row = [...rows.values()].find(item => item.operation_id === id);
      if (!row || !expected.includes(row.state) || row.lease_owner !== owner) return null;
      row.state = next;
      row.lease_owner = null;
      row.last_error_code = code;
      return row;
    }
  };
}

async function fixture(t) {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-storage-service-"));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const disk = createNativeFileStorage({ rootDir });
  const encryption = createNativeStorageEncryption({ keyProvider: () => Buffer.alloc(32, 9) });
  const encryptedStorage = createEncryptedNativeFileStorage({ storage: disk, encryption });
  const metadata = memoryMetadata();
  const operations = memoryOperations();
  return { disk, encryptedStorage, metadata, operations,
    service: createNativeStorageService({ encryptedStorage, metadata, operations }) };
}

test("integrated service writes encrypted blobs and makes PostgreSQL metadata authoritative", async t => {
  const f = await fixture(t);
  const data = Buffer.from("integrated native storage");
  const saved = await f.service.put(41, { name: "private.txt", contentType: "text/plain", data });
  assert.equal(saved.encrypted, true);
  assert.equal(saved.name, "private.txt");
  assert.equal((await f.service.list(41)).length, 1);
  assert.deepEqual((await f.service.get(41, saved.id)).data, data);
  assert.equal((await f.service.get(42, saved.id)), null);
  const usage = await f.service.usage(41);
  assert.equal(usage.fileCount, 1);
  assert.equal(usage.logicalBytes, data.length);
});

test("metadata commit failure compensates by removing the ciphertext blob", async t => {
  const f = await fixture(t);
  f.metadata.create = async () => { throw new Error("database unavailable"); };
  await assert.rejects(f.service.put(41, { data: Buffer.from("temporary") }), /database unavailable/);
  assert.deepEqual(await f.disk.list("41"), []);
});

test("reconciliation reports unindexed blobs without deleting potentially in-flight generations", async t => {
  const f = await fixture(t);
  const active = await f.service.put(41, { data: Buffer.from("active") });
  const orphan = await f.encryptedStorage.put("41", { data: Buffer.from("orphan") });
  await f.disk.remove("41", active.storageKey);
  const result = await f.service.reconcile(41);
  assert.equal(result.removedOrphans, 0);
  assert.equal(result.orphanCandidates, 1);
  assert.equal(result.skipped, "orphan-cleanup-requires-operation-fencing");
  assert.deepEqual(result.missingObjects, [active.id]);
  assert.ok(await f.disk.get("41", orphan.storageKey || orphan.id));
});

test("delete hides metadata before removing the blob and remains account-scoped", async t => {
  const f = await fixture(t);
  const saved = await f.service.put(41, { data: Buffer.from("delete me") });
  assert.equal(await f.service.remove(42, saved.id), false);
  assert.equal(await f.service.remove(41, saved.id), true);
  assert.equal(await f.service.get(41, saved.id), null);
  assert.equal(await f.disk.get("41", saved.storageKey), null);
});

test("reconciliation refuses cleanup when metadata scan reaches its safety cap", async t => {
  const f = await fixture(t);
  const saved = await f.service.put(41, { data: Buffer.from("keep this object") });
  const originalList = f.metadata.list;
  f.metadata.list = async userId => {
    const rows = await originalList(userId);
    return [...rows, ...Array.from({ length: 199 }, (_, index) => ({
      id: "synthetic-" + index, user_id: userId
    }))];
  };
  const result = await f.service.reconcile(41);
  assert.equal(result.skipped, "metadata-scan-limit");
  assert.equal(result.removedOrphans, 0);
  assert.ok(await f.disk.get("41", saved.storageKey));
});


test("upload and delete record durable intents before finalizing ledger states", async t => {
  const f = await fixture(t);
  const saved = await f.service.put(41, { data: Buffer.from("ledger-bound") });
  const upload = [...f.operations.rows.values()].find(row => row.objectId === saved.id && row.operationType === "upload");
  assert.equal(upload.state, "completed");
  assert.equal(await f.service.remove(41, saved.id), true);
  const deletion = [...f.operations.rows.values()].find(row => row.objectId === saved.id && row.operationType === "delete");
  assert.equal(deletion.state, "completed");
});

test("metadata failure leaves a failed durable upload record", async t => {
  const f = await fixture(t);
  f.metadata.create = async () => { throw new Error("database unavailable"); };
  await assert.rejects(f.service.put(41, { data: Buffer.from("temporary") }), /database unavailable/);
  const operation = [...f.operations.rows.values()][0];
  assert.equal(operation.operationType, "upload");
  assert.equal(operation.state, "failed");
});

test("recovery handlers rebuild metadata from an encrypted upload blob and delete idempotently", async t => {
  const f = await fixture(t);
  const objectId = crypto.randomUUID();
  await f.encryptedStorage.put("41", {
    id: objectId, name: "recovered.txt", contentType: "text/plain",
    data: Buffer.from("survives a process restart")
  });
  const handlers = f.service.createRecoveryHandlers();
  const uploadOperation = { user_id: 41, object_id: objectId, operation_id: crypto.randomUUID(), storage_key: crypto.randomUUID() };
  const recovered = await handlers.upload(uploadOperation);
  assert.equal(recovered.id, objectId);
  assert.equal(recovered.storage_key, objectId);
  assert.equal(recovered.display_name, "recovered.txt");
  assert.deepEqual((await f.service.get(41, objectId)).data, Buffer.from("survives a process restart"));
  const deleteOperation = {
    user_id: 41, object_id: objectId,
    operation_id: crypto.randomUUID(), lease_owner: "recovery-delete:test"
  };
  await handlers.delete(deleteOperation);
  await handlers.delete(deleteOperation);
  assert.equal(await f.service.get(41, objectId), null);
  assert.equal(await f.disk.get("41", objectId), null);
});

test("upload recovery refuses to fabricate content when the encrypted blob is absent", async t => {
  const f = await fixture(t);
  const handlers = f.service.createRecoveryHandlers();
  await assert.rejects(
    handlers.upload({ user_id: 41, object_id: crypto.randomUUID() }),
    { code: "N_STORAGE_RECOVERY_BLOB_MISSING" }
  );
});

test("service rejects invalid account identifiers and incomplete dependencies", async t => {
  const f = await fixture(t);
  await assert.rejects(f.service.list("not-an-account"), { code: "N_STORAGE_USER_INVALID" });
  assert.throws(() => createNativeStorageService(), /encrypted file storage/);
});


test("key rotation publishes and verifies a new immutable generation before switching metadata", async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-key-rotation-"));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const disk = createNativeFileStorage({ rootDir });
  const oldKey = Buffer.alloc(32, 11);
  const newKey = Buffer.alloc(32, 22);
  const keyProvider = keyId => keyId === "old-v1" ? oldKey : keyId === "new-v2" ? newKey : null;
  const encryption = createNativeStorageEncryption({ keyProvider, keyId: "old-v1" });
  const encryptedStorage = createEncryptedNativeFileStorage({ storage: disk, encryption });
  const metadata = memoryMetadata();
  const operations = memoryOperations();
  const service = createNativeStorageService({ encryptedStorage, metadata, operations });
  const originalData = Buffer.from("sensitive object survives key rotation");
  const saved = await service.put(41, { name: "rotation.txt", contentType: "text/plain", data: originalData });
  const oldKeyPath = saved.storageKey;
  const result = await service.rotateEncryptionKey(41, saved.id, "new-v2");
  assert.equal(result.rotated, true);
  assert.equal(result.previousKeyId, "old-v1");
  assert.equal(result.keyId, "new-v2");
  assert.equal(result.oldGenerationRemoved, true);
  const current = await metadata.get(41, saved.id);
  assert.equal(current.key_id, "new-v2");
  assert.notEqual(current.storage_key, oldKeyPath);
  assert.deepEqual((await service.get(41, saved.id)).data, originalData);
  assert.equal(await disk.get("41", oldKeyPath), null);
  assert.equal(await service.rotateEncryptionKey(41, saved.id, "new-v2").then(x => x.reason), "already_on_target_key");
});

test("key rotation preserves the old generation when the metadata compare-and-swap does not commit", async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-key-rotation-cas-"));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const disk = createNativeFileStorage({ rootDir });
  const keys = { "old-v1": Buffer.alloc(32, 3), "new-v2": Buffer.alloc(32, 4) };
  const encryption = createNativeStorageEncryption({ keyProvider: id => keys[id] || null, keyId: "old-v1" });
  const encryptedStorage = createEncryptedNativeFileStorage({ storage: disk, encryption });
  const metadata = memoryMetadata();
  const operations = memoryOperations();
  const service = createNativeStorageService({ encryptedStorage, metadata, operations });
  const data = Buffer.from("do not lose this generation");
  const saved = await service.put(41, { data });
  const originalKey = saved.storageKey;
  metadata.updateEncryptionGeneration = async () => null;
  const result = await service.rotateEncryptionKey(41, saved.id, "new-v2");
  assert.equal(result.rotated, false);
  assert.equal(result.reason, "metadata_generation_changed");
  assert.deepEqual((await service.get(41, saved.id)).data, data);
  assert.ok(await disk.get("41", originalKey));
  assert.equal((await disk.list("41")).length, 1);
});


test("key rotation preserves both generations when metadata commit outcome is ambiguous", async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-key-rotation-ambiguous-"));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const disk = createNativeFileStorage({ rootDir });
  const keys = { "old-v1": Buffer.alloc(32, 31), "new-v2": Buffer.alloc(32, 32) };
  const encryption = createNativeStorageEncryption({ keyProvider: id => keys[id] || null, keyId: "old-v1" });
  const encryptedStorage = createEncryptedNativeFileStorage({ storage: disk, encryption });
  const metadata = memoryMetadata();
  const operations = memoryOperations();
  const service = createNativeStorageService({ encryptedStorage, metadata, operations });
  const data = Buffer.from("preserve both sides of ambiguous commit");
  const saved = await service.put(41, { data });
  const originalKey = saved.storageKey;
  metadata.updateEncryptionGeneration = async () => {
    const error = new Error("connection lost during COMMIT");
    error.code = "ECONNRESET";
    throw error;
  };
  await assert.rejects(service.rotateEncryptionKey(41, saved.id, "new-v2"), /connection lost during COMMIT/);
  assert.deepEqual((await service.get(41, saved.id)).data, data);
  assert.ok(await disk.get("41", originalKey));
  assert.equal((await disk.list("41")).length, 2);
});


test("bounded key rotation batches resume from a stable cursor without reprocessing completed objects", async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-key-rotation-batch-"));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const disk = createNativeFileStorage({ rootDir });
  const keys = { "old-v1": Buffer.alloc(32, 41), "new-v2": Buffer.alloc(32, 42) };
  const encryption = createNativeStorageEncryption({ keyProvider: id => keys[id] || null, keyId: "old-v1" });
  const encryptedStorage = createEncryptedNativeFileStorage({ storage: disk, encryption });
  const metadata = memoryMetadata();
  const operations = memoryOperations();
  const service = createNativeStorageService({ encryptedStorage, metadata, operations });
  const saved = [];
  for (let index = 0; index < 3; index += 1) {
    saved.push(await service.put(41, { name: "batch-" + index, data: Buffer.from("batch-data-" + index) }));
  }
  const first = await service.rotateEncryptionKeys(41, "old-v1", "new-v2", { limit: 2 });
  assert.equal(first.scanned, 2);
  assert.equal(first.rotated, 2);
  assert.equal(first.failed, 0);
  assert.equal(first.hasMore, true);
  assert.ok(first.nextCursor);
  const second = await service.rotateEncryptionKeys(41, "old-v1", "new-v2", {
    limit: 2,
    ...first.nextCursor
  });
  assert.equal(second.scanned, 1);
  assert.equal(second.rotated, 1);
  assert.equal(second.hasMore, false);
  for (const item of saved) {
    assert.equal((await service.get(41, item.id)).metadata.keyId, "new-v2");
  }
  const exhausted = await service.rotateEncryptionKeys(41, "old-v1", "new-v2", { limit: 2 });
  assert.equal(exhausted.scanned, 0);
});


test("key rotation removes a new generation after a known quota rollback and keeps the old object", async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-key-rotation-quota-"));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const disk = createNativeFileStorage({ rootDir });
  const keys = { "old-v1": Buffer.alloc(32, 51), "new-v2": Buffer.alloc(32, 52) };
  const encryption = createNativeStorageEncryption({ keyProvider: id => keys[id] || null, keyId: "old-v1" });
  const encryptedStorage = createEncryptedNativeFileStorage({ storage: disk, encryption });
  const metadata = memoryMetadata();
  const operations = memoryOperations();
  const service = createNativeStorageService({ encryptedStorage, metadata, operations });
  const data = Buffer.from("quota-safe key rotation");
  const saved = await service.put(41, { data });
  const originalKey = saved.storageKey;
  metadata.updateEncryptionGeneration = async () => {
    const error = new Error("rotation would exceed quota");
    error.code = "N_STORAGE_QUOTA_EXCEEDED";
    throw error;
  };
  await assert.rejects(service.rotateEncryptionKey(41, saved.id, "new-v2"),
    { code: "N_STORAGE_QUOTA_EXCEEDED" });
  assert.deepEqual((await service.get(41, saved.id)).data, data);
  assert.ok(await disk.get("41", originalKey));
  assert.equal((await disk.list("41")).length, 1);
});
