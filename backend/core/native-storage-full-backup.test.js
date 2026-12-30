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
