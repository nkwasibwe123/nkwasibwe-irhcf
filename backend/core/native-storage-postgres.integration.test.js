"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Pool } = require("pg");
const {
  ensureNativeStorageOperationsSchema,
  createNativeStorageOperationsRepository
} = require("./native-storage-operations");
const {
  ensureNativeStorageMetadataSchema,
  createNativeStorageMetadataRepository
} = require("./native-storage-metadata");

const { createNativeStorageDatabaseBackup } = require("./native-storage-database-backup");
const { createNativeStorageEncryption } = require("./native-storage-encryption");
const { createNativeFileStorage } = require("./native-file-storage");
const { createEncryptedNativeFileStorage } = require("./native-encrypted-file-storage");
const { createNativeStorageBackup } = require("./native-storage-backup");
const { createNativeStorageFullBackup } = require("./native-storage-full-backup");
const { createNativeStorageSnapshotLock } = require("./native-storage-snapshot-lock");
const {
  ensureNativeStorageKeyRotationSchema,
  createNativeStorageKeyRotationRepository
} = require("./native-storage-key-rotation");

const connectionString = process.env.N_STORAGE_TEST_DATABASE_URL || "";

async function withDatabase(t, run) {
  const admin = new Pool({ connectionString, max: 2 });
  const schema = "n_storage_test_" + crypto.randomBytes(8).toString("hex");
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const pool = new Pool({
    connectionString,
    max: 6,
    options: `-c search_path=${schema}`
  });
  t.after(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  });
  await pool.query("CREATE TABLE users (id SERIAL PRIMARY KEY)");
  const user = await pool.query("INSERT INTO users DEFAULT VALUES RETURNING id");
  await ensureNativeStorageOperationsSchema(pool);
  await ensureNativeStorageMetadataSchema(pool);
  await ensureNativeStorageKeyRotationSchema(pool);
  await run({ pool, userId: user.rows[0].id });
}

test("PostgreSQL integration: concurrent workers claim each operation exactly once and stale leases are fenced",
  { skip: !connectionString }, async t => {
    await withDatabase(t, async ({ pool, userId }) => {
      const repo = createNativeStorageOperationsRepository(pool);
      const operationId = crypto.randomUUID();
      const objectId = crypto.randomUUID();
      await repo.create({ operationId, objectId, userId, operationType: "upload" });

      const [first, second] = await Promise.all([
        repo.claim({ workerId: "worker-a", limit: 1, leaseMs: 60000 }),
        repo.claim({ workerId: "worker-b", limit: 1, leaseMs: 60000 })
      ]);
      assert.equal(first.length + second.length, 1);
      const owner = first[0]?.lease_owner || second[0]?.lease_owner;
      const staleOwner = owner === "worker-a" ? "worker-b" : "worker-a";

      await pool.query(
        "UPDATE native_storage_operations SET lease_until=NOW()-INTERVAL '1 second' WHERE operation_id=$1",
        [operationId]
      );
      assert.equal(await repo.transition(operationId, ["pending"], "active", owner), null);

      const reclaimed = await repo.claim({ workerId: staleOwner, limit: 1, leaseMs: 60000 });
      assert.equal(reclaimed.length, 1);
      assert.equal(reclaimed[0].lease_owner, staleOwner);
      assert.equal(await repo.transition(operationId, ["pending"], "active", owner), null);
      const completed = await repo.transition(operationId, ["pending"], "active", staleOwner);
      assert.equal(completed.state, "active");
    });
  });

test("PostgreSQL integration: expired legacy active operations are reclaimable by a new worker", 
  { skip: !connectionString }, async t => {
    await withDatabase(t, async ({ pool, userId }) => {
      const operations = createNativeStorageOperationsRepository(pool);
      const metadata = createNativeStorageMetadataRepository(pool);
      const operationId = crypto.randomUUID();
      const objectId = crypto.randomUUID();
      await operations.create({ operationId, objectId, userId, operationType: "upload" });
      await pool.query(
        "UPDATE native_storage_operations SET state='active', lease_owner='legacy-worker', lease_until=NOW()-INTERVAL '1 second' WHERE operation_id=$1",
        [operationId]
      );
      const [claimed] = await operations.claim({
        workerId: "recovery-after-upgrade", limit: 1, leaseMs: 30000
      });
      assert.ok(claimed);
      assert.equal(claimed.operation_id, operationId);
      assert.equal(claimed.state, "active");
      assert.equal(await operations.renewLease(operationId, claimed.lease_owner, 30000), true);
      const published = await metadata.create({
        userId, id: objectId, name: "legacy-active.bin",
        logicalBytes: 12, storedBytes: 44,
        sha256: crypto.createHash("sha256").update("legacy-active").digest("hex"),
        keyId: "test-v1", operationId, leaseOwner: claimed.lease_owner
      });
      assert.equal(published.id, objectId);
      const completed = await operations.transition(
        operationId, ["pending", "active", "failed"], "completed", claimed.lease_owner
      );
      assert.equal(completed.state, "completed");
    });
  });

test("PostgreSQL integration: per-account advisory lock prevents concurrent quota oversubscription",
  { skip: !connectionString }, async t => {
    await withDatabase(t, async ({ pool, userId }) => {
      const metadata = createNativeStorageMetadataRepository(pool, {
        userQuotaBytes: 100,
        maxFilesPerUser: 10
      });
      const input = () => ({
        userId,
        id: crypto.randomUUID(),
        name: "quota-test.bin",
        logicalBytes: 60,
        storedBytes: 60,
        sha256: crypto.createHash("sha256").update(crypto.randomUUID()).digest("hex"),
        keyId: "test-v1"
      });
      const results = await Promise.allSettled([metadata.create(input()), metadata.create(input())]);
      assert.equal(results.filter(item => item.status === "fulfilled").length, 1);
      assert.equal(results.filter(item => item.status === "rejected" &&
        item.reason.code === "N_STORAGE_QUOTA_EXCEEDED").length, 1);
      const usage = await metadata.usage(userId);
      assert.equal(usage.fileCount, 1);
      assert.equal(usage.storedBytes, 60);
    });
  });

test("PostgreSQL integration: database backup restores tombstones and safely releases source-process operation leases", 
  { skip: !connectionString }, async t => {
    await withDatabase(t, async ({ pool, userId }) => {
      const operations = createNativeStorageOperationsRepository(pool);
      const metadata = createNativeStorageMetadataRepository(pool);
      const backup = createNativeStorageDatabaseBackup({ pool });
      const objectId = crypto.randomUUID();
      const storageKey = crypto.randomUUID();
      const operationId = crypto.randomUUID();
      await metadata.create({
        userId, id: objectId, storageKey, name: "backup-recovery.bin",
        logicalBytes: 16, storedBytes: 48,
        sha256: crypto.createHash("sha256").update("backup-recovery").digest("hex"),
        keyId: "test-v1"
      });
      await operations.create({ operationId, userId, objectId, operationType: "delete" });
      const [lease] = await operations.claim({
        workerId: "backup-inflight-worker", limit: 1, leaseMs: 60000
      });
      assert.ok(lease);
      const tombstone = await metadata.markDeletedWithOperationLease({
        userId, objectId, operationId, leaseOwner: lease.lease_owner
      });
      assert.ok(tombstone.deleted_at);

      const snapshot = await backup.snapshot();
      assert.equal(snapshot.version, 4);
      assert.equal(snapshot.rows[0].storage_key, storageKey);
      assert.equal(snapshot.rows[0].deleted_at != null, true);
      assert.equal(snapshot.operations[0].state, "deleting");
      assert.equal(snapshot.operations[0].lease_owner, lease.lease_owner);

      await pool.query("DELETE FROM native_storage_operations WHERE user_id=$1", [userId]);
      await pool.query("DELETE FROM native_storage_objects WHERE user_id=$1", [userId]);
      const restored = await backup.restore(snapshot);
      assert.deepEqual(restored, { restoredRows: 1, restoredOperations: 1, restoredRotationJobs: 0 });

      const restoredTombstone = await metadata.getIncludingDeleted(userId, objectId);
      assert.equal(restoredTombstone.storage_key, storageKey);
      assert.ok(restoredTombstone.deleted_at);
      const ledger = await pool.query(
        "SELECT state,lease_owner,lease_until FROM native_storage_operations WHERE operation_id=$1",
        [operationId]
      );
      assert.equal(ledger.rows[0].state, "deleting");
      assert.equal(ledger.rows[0].lease_owner, null);
      assert.equal(ledger.rows[0].lease_until, null);
      const [reclaimed] = await operations.claim({
        workerId: "restored-recovery-worker", limit: 1, leaseMs: 60000
      });
      assert.equal(reclaimed.operation_id, operationId);
      assert.equal(reclaimed.lease_owner, "restored-recovery-worker");
    });
  });

test("PostgreSQL integration: recovery completes upload after blob write but before metadata commit",
  { skip: !connectionString }, async t => {
    await withDatabase(t, async ({ pool, userId }) => {
      const operations = createNativeStorageOperationsRepository(pool);
      const metadata = createNativeStorageMetadataRepository(pool);
      const objectId = crypto.randomUUID();
      const operationId = crypto.randomUUID();
      const blob = {
        id: objectId,
        name: "crash-window.bin",
        contentType: "application/octet-stream",
        originalBytes: 12,
        storedBytes: 48,
        sha256: crypto.createHash("sha256").update("test-content").digest("hex"),
        keyId: "test-v1",
        encrypted: true
      };
      const encryptedStorage = {
        async put() { throw new Error("not used"); },
        async get(owner, id) {
          return Number(owner) === userId && id === objectId
            ? { metadata: blob, data: Buffer.alloc(12) }
            : null;
        },
        async list() { return []; },
        async remove() { return true; }
      };
      const { createNativeStorageService } = require("./native-storage-service");
      const service = createNativeStorageService({ encryptedStorage, metadata, operations });
      await operations.create({ operationId, userId, objectId, operationType: "upload" });

      // Simulate process death after ciphertext is durable, before metadata insert.
      const before = await metadata.get(userId, objectId);
      assert.equal(before, null);

      const worker = require("./native-storage-operations").createNativeStorageRecoveryWorker({
        operations,
        handlers: service.createRecoveryHandlers(),
        workerId: "crash-recovery-test",
        batchSize: 1
      });
      const result = await worker.runOnce();
      assert.deepEqual(result, { claimed: 1, completed: 1, failed: 0 });

      const recovered = await metadata.get(userId, objectId);
      assert.ok(recovered);
      assert.equal(recovered.display_name, blob.name);
      assert.equal(Number(recovered.logical_bytes), blob.originalBytes);
      assert.equal(Number(recovered.stored_bytes), blob.storedBytes);
      const ledger = await pool.query(
        "SELECT state FROM native_storage_operations WHERE operation_id=$1", [operationId]
      );
      assert.equal(ledger.rows[0].state, "completed");
    });
  });

test("PostgreSQL integration: stale delete lease cannot tombstone an object after another worker can reclaim it",
  { skip: !connectionString }, async t => {
    await withDatabase(t, async ({ pool, userId }) => {
      const operations = createNativeStorageOperationsRepository(pool);
      const metadata = createNativeStorageMetadataRepository(pool);
      const objectId = crypto.randomUUID();
      const operationId = crypto.randomUUID();
      await metadata.create({
        userId, id: objectId, name: "lease-fence.bin",
        logicalBytes: 9, storedBytes: 41,
        sha256: crypto.createHash("sha256").update("lease-fence").digest("hex"),
        keyId: "test-v1"
      });
      await operations.create({ operationId, userId, objectId, operationType: "delete" });
      const [stale] = await operations.claim({ workerId: "stale-delete-worker", limit: 1, leaseMs: 60000 });
      assert.ok(stale);
      await pool.query(
        "UPDATE native_storage_operations SET lease_until=NOW()-INTERVAL '1 second' WHERE operation_id=$1",
        [operationId]
      );
      await assert.rejects(metadata.markDeletedWithOperationLease({
        userId, objectId, operationId, leaseOwner: stale.lease_owner
      }), { code: "N_STORAGE_OPERATION_LEASE_LOST" });
      assert.ok(await metadata.get(userId, objectId), "stale worker must not hide the object");

      const [current] = await operations.claim({ workerId: "current-delete-worker", limit: 1, leaseMs: 60000 });
      assert.ok(current);
      assert.equal(current.lease_owner, "current-delete-worker");
      const tombstone = await metadata.markDeletedWithOperationLease({
        userId, objectId, operationId, leaseOwner: current.lease_owner
      });
      assert.ok(tombstone.deleted_at);
      assert.equal(await metadata.get(userId, objectId), null);
    });
  });

test("PostgreSQL integration: recovery finishes delete after metadata is hidden but blob removal was interrupted",
  { skip: !connectionString }, async t => {
    await withDatabase(t, async ({ pool, userId }) => {
      const operations = createNativeStorageOperationsRepository(pool);
      const metadata = createNativeStorageMetadataRepository(pool);
      const objectId = crypto.randomUUID();
      const operationId = crypto.randomUUID();
      await metadata.create({
        userId, id: objectId, name: "delete-crash.bin",
        logicalBytes: 8, storedBytes: 40,
        sha256: crypto.createHash("sha256").update("delete-content").digest("hex"),
        keyId: "test-v1"
      });
      let blobPresent = true;
      const encryptedStorage = {
        async put() { throw new Error("not used"); },
        async get() { return null; },
        async list() { return []; },
        async remove(owner, id, storageKey) {
          if (Number(owner) === userId && id === objectId && storageKey === objectId) blobPresent = false;
          return true;
        }
      };
      const { createNativeStorageService } = require("./native-storage-service");
      const service = createNativeStorageService({ encryptedStorage, metadata, operations });
      await operations.create({ operationId, userId, objectId, operationType: "delete" });
      // Simulate a process crash after the durable tombstone commits but
      // before the physical generation is removed.
      const [crashedWorkerLease] = await operations.claim({
        workerId: "crashed-delete-worker", limit: 1, leaseMs: 60000
      });
      assert.ok(crashedWorkerLease);
      const committedTombstone = await metadata.markDeletedWithOperationLease({
        userId, objectId, operationId, leaseOwner: crashedWorkerLease.lease_owner
      });
      assert.ok(committedTombstone.deleted_at);
      await pool.query(
        "UPDATE native_storage_operations SET lease_until=NOW()-INTERVAL '1 second' WHERE operation_id=$1",
        [operationId]
      );
      const worker = require("./native-storage-operations").createNativeStorageRecoveryWorker({
        operations,
        handlers: service.createRecoveryHandlers(),
        workerId: "delete-recovery-test",
        batchSize: 1
      });
      const result = await worker.runOnce();
      assert.deepEqual(result, { claimed: 1, completed: 1, failed: 0 });
      assert.equal(blobPresent, false);
      assert.equal(await metadata.get(userId, objectId), null);
      const tombstone = await metadata.getIncludingDeleted(userId, objectId);
      assert.ok(tombstone.deleted_at);
      assert.equal(tombstone.storage_key, objectId);
      const ledger = await pool.query(
        "SELECT state FROM native_storage_operations WHERE operation_id=$1", [operationId]
      );
      assert.equal(ledger.rows[0].state, "completed");
    });
  });


test("PostgreSQL integration: key rotation compare-and-swap switches one immutable generation", {
  skip: !connectionString
}, async t => {
  await withDatabase(t, async ({ pool, userId }) => {
    const metadata = createNativeStorageMetadataRepository(pool);
    const objectId = crypto.randomUUID();
    const oldStorageKey = crypto.randomUUID();
    const newStorageKey = crypto.randomUUID();
    await metadata.create({
      userId, id: objectId, storageKey: oldStorageKey,
      name: "key-rotation.bin", logicalBytes: 14, storedBytes: 46,
      sha256: crypto.createHash("sha256").update("key-rotation").digest("hex"),
      keyId: "old-v1"
    });
    const updated = await metadata.updateEncryptionGeneration({
      userId, objectId, expectedStorageKey: oldStorageKey,
      storageKey: newStorageKey, keyId: "new-v2", storedBytes: 62,
      sha256: crypto.createHash("sha256").update("rotated-ciphertext").digest("hex")
    });
    assert.equal(updated.storage_key, newStorageKey);
    assert.equal(updated.key_id, "new-v2");
    assert.equal(Number(updated.stored_bytes), 62);
    const stale = await metadata.updateEncryptionGeneration({
      userId, objectId, expectedStorageKey: oldStorageKey,
      storageKey: crypto.randomUUID(), keyId: "other-v3", storedBytes: 70,
      sha256: crypto.createHash("sha256").update("other-ciphertext").digest("hex")
    });
    assert.equal(stale, null);
    const authoritative = await metadata.get(userId, objectId);
    assert.equal(authoritative.storage_key, newStorageKey);
    assert.equal(authoritative.key_id, "new-v2");
  });
});


test("PostgreSQL integration: key rotation cursor pages remain stable as earlier rows change key IDs", {
  skip: !connectionString
}, async t => {
  await withDatabase(t, async ({ pool, userId }) => {
    const metadata = createNativeStorageMetadataRepository(pool);
    const ids = [];
    for (let index = 0; index < 3; index += 1) {
      const id = crypto.randomUUID();
      ids.push(id);
      await metadata.create({
        userId, id, storageKey: crypto.randomUUID(),
        name: "rotation-page-" + index, logicalBytes: 8, storedBytes: 40,
        sha256: crypto.createHash("sha256").update("rotation-page-" + index).digest("hex"),
        keyId: "old-v1"
      });
    }
    const first = await metadata.listByKeyId(userId, "old-v1", { limit: 2 });
    assert.equal(first.rows.length, 2);
    assert.equal(first.hasMore, true);
    const last = first.rows[1];
    for (const row of first.rows) {
      await metadata.updateEncryptionGeneration({
        userId, objectId: row.id,
        expectedStorageKey: row.storage_key,
        storageKey: crypto.randomUUID(),
        keyId: "new-v2",
        storedBytes: 44,
        sha256: crypto.createHash("sha256").update("rotated-" + row.id).digest("hex")
      });
    }
    const second = await metadata.listByKeyId(userId, "old-v1", {
      limit: 2, afterCreatedAt: last.created_at, afterId: last.id
    });
    assert.equal(second.rows.length, 1);
    assert.equal(second.rows[0].id, ids.find(id => id !== first.rows[0].id && id !== first.rows[1].id));
    assert.equal(second.hasMore, false);
  });
});


test("PostgreSQL integration: durable rotation jobs serialize claims and persist resumable cursors", {
  skip: !connectionString
}, async t => {
  await withDatabase(t, async ({ pool, userId }) => {
    const jobs = createNativeStorageKeyRotationRepository(pool);
    const created = await jobs.enqueue({ userId, sourceKeyId: "old-v1", targetKeyId: "new-v2" });
    const replay = await jobs.enqueue({ userId, sourceKeyId: "old-v1", targetKeyId: "new-v2" });
    assert.equal(replay.job_id, created.job_id);
    const [first, second] = await Promise.all([
      jobs.claim({ workerId: "rotation-worker-a", leaseMs: 60000 }),
      jobs.claim({ workerId: "rotation-worker-b", leaseMs: 60000 })
    ]);
    assert.equal(Number(Boolean(first)) + Number(Boolean(second)), 1);
    const claimed = first || second;
    const owner = claimed.lease_owner;
    const progress = await jobs.saveProgress(claimed, owner, {
      scanned: 2, rotated: 2, failed: 0, hasMore: true,
      nextCursor: {
        afterCreatedAt: "2026-12-30T10:00:00.000Z",
        afterId: crypto.randomUUID()
      }
    });
    assert.equal(progress.state, "queued");
    assert.equal(Number(progress.scanned), 2);
    assert.equal(progress.cursor_object_id.length, 36);
    const resumed = await jobs.claim({ workerId: "rotation-worker-next", leaseMs: 60000 });
    assert.equal(resumed.job_id, created.job_id);
    assert.equal(resumed.cursor_object_id, progress.cursor_object_id);
    assert.equal(await jobs.saveProgress(resumed, "rotation-worker-next", {
      scanned: 1, rotated: 1, failed: 0, hasMore: false, nextCursor: null
    }).then(row => row.state), "completed");
    assert.equal((await jobs.get(created.job_id)).state, "completed");
    assert.equal((await jobs.list(userId)).length, 1);
  });
});

test("PostgreSQL integration: expired rotation leases are fenced and exhausted jobs pause", {
  skip: !connectionString
}, async t => {
  await withDatabase(t, async ({ pool, userId }) => {
    const jobs = createNativeStorageKeyRotationRepository(pool);
    const created = await jobs.enqueue({ userId, sourceKeyId: "old-v3", targetKeyId: "new-v4" });
    const first = await jobs.claim({ workerId: "rotation-old", leaseMs: 60000 });
    await pool.query(
      "UPDATE native_storage_key_rotation_jobs SET lease_until=NOW()-INTERVAL '1 second' WHERE job_id=$1",
      [created.job_id]
    );
    const second = await jobs.claim({ workerId: "rotation-new", leaseMs: 60000 });
    assert.equal(second.lease_owner, "rotation-new");
    assert.equal(await jobs.saveProgress(first, "rotation-old", {
      scanned: 1, rotated: 1, failed: 0, hasMore: false, nextCursor: null
    }), null);
    await pool.query(
      "UPDATE native_storage_key_rotation_jobs SET attempts=max_attempts,lease_until=NOW()-INTERVAL '1 second' WHERE job_id=$1",
      [created.job_id]
    );
    assert.equal(await jobs.claim({ workerId: "rotation-next", leaseMs: 60000 }), null);
    const exhausted = await jobs.get(created.job_id);
    assert.equal(exhausted.state, "failed");
    assert.equal(exhausted.last_error_code, "N_STORAGE_ROTATION_ATTEMPTS_EXHAUSTED");
  });
});


test("PostgreSQL integration: encryption key usage excludes deleted objects and reports live bytes", {
  skip: !connectionString
}, async t => {
  await withDatabase(t, async ({ pool, userId }) => {
    const metadata = createNativeStorageMetadataRepository(pool);
    const oldId = crypto.randomUUID();
    const newId = crypto.randomUUID();
    const make = (id, keyId, bytes) => ({
      userId, id, storageKey: crypto.randomUUID(), name: "key-usage.bin",
      logicalBytes: bytes, storedBytes: bytes + 32,
      sha256: crypto.createHash("sha256").update(id).digest("hex"),
      keyId
    });
    await metadata.create(make(oldId, "old-v1", 16));
    await metadata.create(make(newId, "new-v2", 32));
    await metadata.markDeleted(userId, oldId);
    assert.deepEqual(await metadata.keyUsage(userId), [
      { keyId: "new-v2", objectCount: 1, storedBytes: 64 }
    ]);
  });
});


test("PostgreSQL integration: full encrypted restore drill restores blobs, metadata, and key rotation cursor", {
  skip: !connectionString
}, async t => {
  await withDatabase(t, async ({ pool: sourcePool, userId }) => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-full-restore-drill-"));
    const sourceRoot = path.join(base, "source-data");
    const targetRoot = path.join(base, "target-data");
    const backupRoot = path.join(base, "backups");
    await fs.mkdir(backupRoot, { recursive: true });
    t.after(() => fs.rm(base, { recursive: true, force: true }));

    const keys = {
      "old-v1": Buffer.alloc(32, 71),
      "new-v2": Buffer.alloc(32, 72)
    };
    const encryption = createNativeStorageEncryption({
      keyProvider: keyId => keys[keyId] || null,
      keyId: "new-v2"
    });
    const sourceDisk = createNativeFileStorage({ rootDir: sourceRoot });
    const sourceStorage = createEncryptedNativeFileStorage({ storage: sourceDisk, encryption });
    const sourceMetadata = createNativeStorageMetadataRepository(sourcePool);
    const sourceJobs = createNativeStorageKeyRotationRepository(sourcePool);
    const objectId = crypto.randomUUID();
    const storageKey = crypto.randomUUID();
    const original = Buffer.from("full restore drill: encrypted data and durable rotation cursor");
    const saved = await sourceStorage.put(String(userId), {
      id: objectId, storageKey, keyId: "old-v1",
      name: "restore-drill.txt", contentType: "text/plain", data: original
    });
    await sourceMetadata.create({
      userId, id: objectId, storageKey, name: saved.name,
      contentType: saved.contentType, logicalBytes: saved.bytes,
      storedBytes: saved.storedBytes, sha256: saved.sha256, keyId: saved.keyId
    });

    const rotation = await sourceJobs.enqueue({ userId, sourceKeyId: "old-v1", targetKeyId: "new-v2" });
    const claimed = await sourceJobs.claim({ workerId: "restore-drill-source", leaseMs: 60000 });
    assert.equal(claimed.job_id, rotation.job_id);
    const cursor = { afterCreatedAt: "2026-12-30T10:00:00.000Z", afterId: crypto.randomUUID() };
    await sourceJobs.saveProgress(claimed, "restore-drill-source", {
      scanned: 0, rotated: 0, failed: 0, hasMore: true, nextCursor: cursor
    });

    const sourceFileBackup = createNativeStorageBackup({
      storageRoot: sourceRoot, backupRoot, encryption
    });
    const sourceDatabaseBackup = createNativeStorageDatabaseBackup({ pool: sourcePool });
    const sourceFullBackup = createNativeStorageFullBackup({
      fileBackup: sourceFileBackup,
      databaseBackup: sourceDatabaseBackup,
      encryption, backupRoot, storageRoot: sourceRoot,
      snapshotLock: createNativeStorageSnapshotLock({ pool: sourcePool })
    });
    const backup = await sourceFullBackup.createBackup();
    assert.equal(backup.fileBackup.objectCount, 1);

    const admin = new Pool({ connectionString, max: 2 });
    const schema = "n_storage_restore_" + crypto.randomBytes(8).toString("hex");
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const targetPool = new Pool({ connectionString, max: 6, options: `-c search_path=${schema}` });
    t.after(async () => {
      await targetPool.end();
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.end();
    });
    await targetPool.query("CREATE TABLE users (id INTEGER PRIMARY KEY)");
    await targetPool.query("INSERT INTO users(id) VALUES($1)", [userId]);
    await ensureNativeStorageOperationsSchema(targetPool);
    await ensureNativeStorageMetadataSchema(targetPool);
    await ensureNativeStorageKeyRotationSchema(targetPool);

    const targetFileBackup = createNativeStorageBackup({
      storageRoot: targetRoot, backupRoot, encryption
    });
    const targetDatabaseBackup = createNativeStorageDatabaseBackup({ pool: targetPool });
    const targetFullBackup = createNativeStorageFullBackup({
      fileBackup: targetFileBackup,
      databaseBackup: targetDatabaseBackup,
      encryption, backupRoot, storageRoot: targetRoot,
      snapshotLock: createNativeStorageSnapshotLock({ pool: targetPool })
    });
    const restored = await targetFullBackup.restoreBackup(backup.backupId);
    assert.equal(restored.fileResult.restoredObjects, 1);
    assert.equal(restored.databaseResult.restoredRows, 1);
    assert.equal(restored.databaseResult.restoredRotationJobs, 1);

    const targetDisk = createNativeFileStorage({ rootDir: targetRoot });
    const targetStorage = createEncryptedNativeFileStorage({ storage: targetDisk, encryption });
    const targetMetadata = createNativeStorageMetadataRepository(targetPool);
    const targetJobs = createNativeStorageKeyRotationRepository(targetPool);
    const restoredObject = await targetMetadata.get(userId, objectId);
    assert.equal(restoredObject.storage_key, storageKey);
    assert.equal(restoredObject.key_id, "old-v1");
    assert.deepEqual((await targetStorage.get(String(userId), objectId, storageKey)).data, original);
    const restoredJob = await targetJobs.get(rotation.job_id);
    assert.equal(restoredJob.state, "queued");
    assert.equal(restoredJob.cursor_object_id, cursor.afterId);
    assert.equal(restoredJob.lease_owner, null);
    assert.equal(restoredJob.lease_until, null);
  });
});
