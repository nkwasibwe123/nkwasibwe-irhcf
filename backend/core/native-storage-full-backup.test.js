"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createNativeStorageEncryption } = require("./native-storage-encryption");
const { createNativeStorageFullBackup } = require("./native-storage-full-backup");

const snapshot = {
  format: "NKWASIBWE_IRHCF_STORAGE_METADATA",
  version: 2,
  rowCount: 1,
  operationCount: 0,
  operations: [],
  rows: [{
    id: "8c2a35c7-3a7a-4c42-8a44-59b2edc8330f",
    user_id: 42,
    display_name: "note.txt",
    content_type: "text/plain",
    logical_bytes: "12",
    stored_bytes: "48",
    sha256: "a".repeat(64),
    encrypted: true,
    key_id: "local-v1",
    created_at: "2026-12-30T10:00:00.000Z",
    deleted_at: null
  }]
};

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-full-backup-"));
  const backupRoot = path.join(base, "backups");
  const storageRoot = path.join(base, "restored-data");
  await fs.mkdir(backupRoot);
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const id = "8c2a35c7-3a7a-4c42-8a44-59b2edc8330f";
  const filePath = path.join(backupRoot, id + ".nbackup");
  const fileBackup = {
    async createBackup() {
      await fs.writeFile(filePath, Buffer.from("encrypted-file-backup"));
      return { backupId: id, path: filePath, objectCount: 1 };
    },
    async restoreBackup() {
      await fs.mkdir(storageRoot);
      await fs.writeFile(path.join(storageRoot, "restored.blob"), "ciphertext");
      return { restoredObjects: 1 };
    }
  };
  const calls = [];
  const databaseBackup = {
    async snapshot() { calls.push("snapshot"); return snapshot; },
    async restore(value) { calls.push("restore"); assert.equal(value.rowCount, 1); return { restoredRows: 1, restoredOperations: 0 }; }
  };
  const encryption = createNativeStorageEncryption({ keyProvider: () => Buffer.alloc(32, 9) });
  const full = createNativeStorageFullBackup({ fileBackup, databaseBackup, encryption, backupRoot, storageRoot });
  return { full, calls, backupRoot, storageRoot, filePath, id };
}

test("full backup and restore both execute under the exclusive snapshot lock", async t => {
  const f = await fixture(t);
  const lockCalls = [];
  const full = createNativeStorageFullBackup({
    fileBackup: {
      createBackup: f.full.createBackup ? async () => {
        await fs.writeFile(f.filePath, "encrypted-file-backup");
        return { backupId: f.id, path: f.filePath, objectCount: 1 };
      } : undefined,
      restoreBackup: async () => {
        await fs.mkdir(f.storageRoot);
        return { restoredObjects: 0 };
      }
    },
    databaseBackup: {
      async snapshot() { lockCalls.push("snapshot"); return snapshot; },
      async restore() { lockCalls.push("restore"); return { restoredRows: 1, restoredOperations: 0 }; }
    },
    encryption: createNativeStorageEncryption({ keyProvider: () => Buffer.alloc(32, 9) }),
    backupRoot: f.backupRoot,
    storageRoot: f.storageRoot,
    snapshotLock: {
      async withBackupLock(task) {
        lockCalls.push("exclusive-enter");
        try { return await task(); }
        finally { lockCalls.push("exclusive-exit"); }
      },
      async withMutationLock(task) { return task(); }
    }
  });
  await full.createBackup();
  await full.restoreBackup(f.id);
  assert.deepEqual(lockCalls, [
    "exclusive-enter", "snapshot", "exclusive-exit",
    "exclusive-enter", "restore", "exclusive-exit"
  ]);
});

test("creates a paired file and encrypted metadata backup", async t => {
  const f = await fixture(t);
  const result = await f.full.createBackup();
  assert.equal(result.backupId, f.id);
  assert.equal(f.calls[0], "snapshot");
  const encrypted = await fs.readFile(path.join(f.backupRoot, f.id + ".nmeta"));
  assert.equal(encrypted.toString().includes("note.txt"), false);
});

test("restores files and metadata from a paired backup", async t => {
  const f = await fixture(t);
  await f.full.createBackup();
  const result = await f.full.restoreBackup(f.id);
  assert.equal(result.databaseResult.restoredRows, 1);
  assert.equal(result.databaseResult.restoredOperations, 0);
  assert.deepEqual(f.calls, ["snapshot", "restore"]);
  assert.equal(await fs.readFile(path.join(f.storageRoot, "restored.blob"), "utf8"), "ciphertext");
});

test("removes partial file backup when metadata snapshot fails", async t => {
  const f = await fixture(t);
  const broken = createNativeStorageFullBackup({
    fileBackup: {
      createBackup: f.full.createBackup ? async () => {
        await fs.writeFile(f.filePath, "encrypted");
        return { backupId: f.id, path: f.filePath };
      } : undefined,
      restoreBackup: async () => ({})
    },
    databaseBackup: { snapshot: async () => { throw new Error("db offline"); }, restore: async () => ({}) },
    encryption: createNativeStorageEncryption({ keyProvider: () => Buffer.alloc(32, 9) }),
    backupRoot: f.backupRoot,
    storageRoot: f.storageRoot
  });
  await assert.rejects(broken.createBackup(), /db offline/);
  await assert.rejects(fs.access(f.filePath));
});

test("preserves restored ciphertext when database metadata restore outcome is ambiguous", async t => {
  const f = await fixture(t);
  await f.full.createBackup();
  const broken = createNativeStorageFullBackup({
    fileBackup: {
      createBackup: async () => ({}),
      restoreBackup: async () => {
        await fs.mkdir(f.storageRoot);
        await fs.writeFile(path.join(f.storageRoot, "blob"), "ciphertext");
        return { restoredObjects: 1 };
      }
    },
    databaseBackup: { snapshot: async () => snapshot, restore: async () => { throw new Error("db restore failed"); } },
    encryption: createNativeStorageEncryption({ keyProvider: () => Buffer.alloc(32, 9) }),
    backupRoot: f.backupRoot,
    storageRoot: f.storageRoot
  });
  await assert.rejects(broken.restoreBackup(f.id), /db restore failed/);
  assert.equal(await fs.readFile(path.join(f.storageRoot, "blob"), "utf8"), "ciphertext");
});


test("backup retention prunes only complete old pairs and always keeps the newest configured count", async t => {
  const f = await fixture(t);
  let sequence = 0;
  const fileBackup = {
    async createBackup() {
      sequence += 1;
      const id = [
        "00000000-0000-4000-8000-" + String(sequence).padStart(12, "0")
      ][0];
      const filePath = path.join(f.backupRoot, id + ".nbackup");
      await fs.writeFile(filePath, "encrypted-file-backup-" + sequence, { flag: "wx" });
      return { backupId: id, path: filePath, objectCount: 0 };
    },
    async restoreBackup() { return { restoredObjects: 0 }; }
  };
  const full = createNativeStorageFullBackup({
    fileBackup,
    databaseBackup: { snapshot: async () => ({ ...snapshot }), restore: async () => ({}) },
    encryption: createNativeStorageEncryption({ keyProvider: () => Buffer.alloc(32, 9) }),
    backupRoot: f.backupRoot,
    storageRoot: f.storageRoot
  });
  const ids = [];
  for (let index = 0; index < 5; index += 1) {
    ids.push((await full.createBackup()).backupId);
  }
  const old = new Date("2020-01-01T00:00:00.000Z");
  for (const id of ids.slice(0, 3)) {
    await fs.utimes(path.join(f.backupRoot, id + ".nbackup"), old, old);
    await fs.utimes(path.join(f.backupRoot, id + ".nmeta"), old, old);
  }
  const orphan = path.join(f.backupRoot, "orphan.nbackup");
  await fs.writeFile(orphan, "leave untouched");
  const result = await full.pruneBackups({
    keepLast: 2,
    maxBackups: 3,
    maxAgeMs: 1000,
    now: Date.now()
  });
  assert.deepEqual(result.removedBackupIds.sort(), ids.slice(0, 3).sort());
  assert.equal(result.retainedBackups, 2);
  for (const id of ids.slice(0, 3)) {
    await assert.rejects(fs.access(path.join(f.backupRoot, id + ".nbackup")));
    await assert.rejects(fs.access(path.join(f.backupRoot, id + ".nmeta")));
  }
  for (const id of ids.slice(3)) {
    await fs.access(path.join(f.backupRoot, id + ".nbackup"));
    await fs.access(path.join(f.backupRoot, id + ".nmeta"));
  }
  assert.equal(await fs.readFile(orphan, "utf8"), "leave untouched");
});

test("backup retention rejects unsafe limits before deleting anything", async t => {
  const f = await fixture(t);
  await assert.rejects(f.full.pruneBackups({ keepLast: 0 }), {
    code: "N_STORAGE_BACKUP_RETENTION_INVALID"
  });
});


test("migrates both encrypted backup files to a target key and verifies them before replacement", async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-backup-rekey-"));
  const backupRoot = path.join(base, "backups");
  const storageRoot = path.join(base, "storage");
  await fs.mkdir(backupRoot);
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const id = "8c2a35c7-3a7a-4c42-8a44-59b2edc8330f";
  const keys = new Map([
    ["old-v1", Buffer.alloc(32, 3)],
    ["new-v2", Buffer.alloc(32, 7)]
  ]);
  const encryption = createNativeStorageEncryption({
    keyId: "old-v1",
    keyProvider: keyId => keys.get(keyId)
  });
  const manifest = {
    format: "NKWASIBWE_IRHCF_NATIVE_STORAGE_BACKUP",
    version: 1,
    backupId: id,
    createdAt: "2026-12-30T10:00:00.000Z",
    objectCount: 0,
    storedBytes: 0,
    objects: []
  };
  const metadata = {
    format: "NKWASIBWE_IRHCF_STORAGE_METADATA",
    version: 2,
    rowCount: 0,
    operationCount: 0,
    operations: [],
    rows: []
  };
  await fs.writeFile(path.join(backupRoot, id + ".nbackup"),
    encryption.encrypt(Buffer.from(JSON.stringify(manifest)), { userId: "backup", objectId: id }));
  await fs.writeFile(path.join(backupRoot, id + ".nmeta"),
    encryption.encrypt(Buffer.from(JSON.stringify(metadata)), { userId: "backup", objectId: id }));
  // Simulate a crash after the first member was atomically replaced.
  const firstPath = path.join(backupRoot, id + ".nbackup");
  const firstPlaintext = encryption.decrypt(await fs.readFile(firstPath), { userId: "backup", objectId: id });
  await fs.writeFile(firstPath, encryption.encrypt(firstPlaintext, {
    userId: "backup", objectId: id, keyId: "new-v2"
  }));
  const fileBackup = { createBackup: async () => ({}), restoreBackup: async () => ({}) };
  const databaseBackup = { snapshot: async () => metadata, restore: async () => ({}) };
  const full = createNativeStorageFullBackup({
    fileBackup, databaseBackup, encryption, backupRoot, storageRoot
  });

  const result = await full.migrateBackupEncryptionKey(id, { targetKeyId: "new-v2" });
  assert.deepEqual(result.migratedFiles.sort(), [id + ".nbackup", id + ".nmeta"].sort());
  for (const suffix of [".nbackup", ".nmeta"]) {
    const envelope = await fs.readFile(path.join(backupRoot, id + suffix));
    const keyLength = envelope[9];
    assert.equal(envelope.subarray(10, 10 + keyLength).toString("utf8"), "new-v2");
    const plaintext = encryption.decrypt(envelope, { userId: "backup", objectId: id });
    assert.ok(plaintext.length > 0);
  }
  // Re-running is safe and supports recovery after an interrupted two-file migration.
  const repeated = await full.migrateBackupEncryptionKey(id, { targetKeyId: "new-v2" });
  assert.equal(repeated.migratedFiles.length, 2);
});

test("refuses to migrate an incomplete or invalid backup pair before replacing either file", async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-backup-rekey-invalid-"));
  const backupRoot = path.join(base, "backups");
  const storageRoot = path.join(base, "storage");
  await fs.mkdir(backupRoot);
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const id = "8c2a35c7-3a7a-4c42-8a44-59b2edc8330f";
  const encryption = createNativeStorageEncryption({ keyProvider: () => Buffer.alloc(32, 4) });
  const filePath = path.join(backupRoot, id + ".nbackup");
  const original = encryption.encrypt(Buffer.from(JSON.stringify({
    format: "WRONG_FORMAT", backupId: id
  })), { userId: "backup", objectId: id });
  await fs.writeFile(filePath, original);
  await fs.writeFile(path.join(backupRoot, id + ".nmeta"),
    encryption.encrypt(Buffer.from(JSON.stringify(snapshot)), { userId: "backup", objectId: id }));
  const full = createNativeStorageFullBackup({
    fileBackup: { createBackup: async () => ({}), restoreBackup: async () => ({}) },
    databaseBackup: { snapshot: async () => snapshot, restore: async () => ({}) },
    encryption, backupRoot, storageRoot
  });
  await assert.rejects(full.migrateBackupEncryptionKey(id, { targetKeyId: "target-v2" }), {
    code: "N_STORAGE_BACKUP_INVALID"
  });
  assert.deepEqual(await fs.readFile(filePath), original);
});


async function validRekeyFixture(t, keyProvider) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-backup-rekey-safe-"));
  const backupRoot = path.join(base, "backups");
  const storageRoot = path.join(base, "storage");
  await fs.mkdir(backupRoot);
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const id = "8c2a35c7-3a7a-4c42-8a44-59b2edc8330f";
  const encryption = createNativeStorageEncryption({ keyId: "old-v1", keyProvider });
  const manifest = {
    format: "NKWASIBWE_IRHCF_NATIVE_STORAGE_BACKUP", version: 1,
    backupId: id, createdAt: "2026-12-30T10:00:00.000Z",
    objectCount: 0, storedBytes: 0, objects: []
  };
  const metadata = {
    format: "NKWASIBWE_IRHCF_STORAGE_METADATA", version: 2,
    rowCount: 0, operationCount: 0, operations: [], rows: []
  };
  await fs.writeFile(path.join(backupRoot, id + ".nbackup"),
    encryption.encrypt(Buffer.from(JSON.stringify(manifest)), { userId: "backup", objectId: id }));
  await fs.writeFile(path.join(backupRoot, id + ".nmeta"),
    encryption.encrypt(Buffer.from(JSON.stringify(metadata)), { userId: "backup", objectId: id }));
  const full = createNativeStorageFullBackup({
    fileBackup: { createBackup: async () => ({}), restoreBackup: async () => ({}) },
    databaseBackup: { snapshot: async () => metadata, restore: async () => ({}) },
    encryption, backupRoot, storageRoot
  });
  return { id, full, backupRoot };
}


test("a migrated backup pair restores using only the target encryption key", async t => {
  const keys = new Map([["old-v1", Buffer.alloc(32, 5)], ["target-v2", Buffer.alloc(32, 6)]]);
  const f = await validRekeyFixture(t, keyId => {
    const key = keys.get(keyId);
    if (!key) {
      const error = new Error("Native storage encryption key was not found.");
      error.code = "N_STORAGE_KEY_NOT_FOUND";
      throw error;
    }
    return key;
  });
  await f.full.migrateBackupEncryptionKey(f.id, { targetKeyId: "target-v2" });

  const targetOnlyEncryption = createNativeStorageEncryption({
    keyId: "target-v2",
    keyProvider: keyId => keyId === "target-v2" ? Buffer.alloc(32, 6) : undefined
  });
  let restoredSnapshot;
  const restoreOnly = createNativeStorageFullBackup({
    fileBackup: {
      createBackup: async () => ({}),
      restoreBackup: async backupId => {
        const envelope = await fs.readFile(path.join(f.backupRoot, backupId + ".nbackup"));
        const manifest = JSON.parse(targetOnlyEncryption.decrypt(envelope, { userId: "backup", objectId: backupId }).toString("utf8"));
        assert.equal(manifest.backupId, f.id);
        return { restoredManifest: true };
      }
    },
    databaseBackup: {
      snapshot: async () => ({ format: "NKWASIBWE_IRHCF_STORAGE_METADATA", version: 2, rowCount: 0, operationCount: 0, operations: [], rows: [] }),
      restore: async snapshotValue => { restoredSnapshot = snapshotValue; return { restoredRows: snapshotValue.rowCount }; }
    },
    encryption: targetOnlyEncryption,
    backupRoot: f.backupRoot,
    storageRoot: path.join(path.dirname(f.backupRoot), "target-only-restore")
  });
  const result = await restoreOnly.restoreBackup(f.id);
  assert.equal(result.fileResult.restoredManifest, true);
  assert.equal(result.databaseResult.restoredRows, 0);
  assert.equal(restoredSnapshot.format, "NKWASIBWE_IRHCF_STORAGE_METADATA");
});

test("backup key migration rejects symlink members without reading through them", async t => {
  const keys = new Map([["old-v1", Buffer.alloc(32, 5)], ["target-v2", Buffer.alloc(32, 6)]]);
  const f = await validRekeyFixture(t, keyId => keys.get(keyId));
  const source = path.join(f.backupRoot, f.id + ".nbackup");
  const outside = path.join(path.dirname(f.backupRoot), "outside.nbackup");
  const original = await fs.readFile(source);
  await fs.writeFile(outside, original);
  await fs.rm(source);
  await fs.symlink(outside, source);
  await assert.rejects(f.full.migrateBackupEncryptionKey(f.id, { targetKeyId: "target-v2" }), {
    code: "N_STORAGE_FULL_BACKUP_PATH_UNSAFE"
  });
  assert.deepEqual(await fs.readFile(outside), original);
});

test("backup key migration checks target key availability before replacing either member", async t => {
  const keys = new Map([["old-v1", Buffer.alloc(32, 5)]]);
  const f = await validRekeyFixture(t, keyId => {
    const key = keys.get(keyId);
    if (!key) {
      const error = new Error("Native storage encryption key was not found.");
      error.code = "N_STORAGE_KEY_NOT_FOUND";
      throw error;
    }
    return key;
  });
  const filePath = path.join(f.backupRoot, f.id + ".nbackup");
  const metadataPath = path.join(f.backupRoot, f.id + ".nmeta");
  const beforeFile = await fs.readFile(filePath);
  const beforeMetadata = await fs.readFile(metadataPath);
  await assert.rejects(f.full.migrateBackupEncryptionKey(f.id, { targetKeyId: "missing-key" }), {
    code: "N_STORAGE_KEY_NOT_FOUND"
  });
  assert.deepEqual(await fs.readFile(filePath), beforeFile);
  assert.deepEqual(await fs.readFile(metadataPath), beforeMetadata);
});

test("full restore rejects symbolic-link metadata before restoring file content", async t => {
  const f = await fixture(t);
  await f.full.createBackup();
  const metadataPath = path.join(f.backupRoot, f.id + ".nmeta");
  const outside = path.join(path.dirname(f.backupRoot), "outside.nmeta");
  const original = await fs.readFile(metadataPath);
  await fs.writeFile(outside, original);
  await fs.rm(metadataPath);
  await fs.symlink(outside, metadataPath);
  await assert.rejects(f.full.restoreBackup(f.id), {
    code: "N_STORAGE_FULL_BACKUP_PATH_UNSAFE"
  });
  assert.deepEqual(await fs.readFile(outside), original);
  await assert.rejects(fs.access(f.storageRoot), { code: "ENOENT" });
});
