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
const { createNativeStorageBackup } = require("./native-storage-backup");

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-native-backup-"));
  const storageRoot = path.join(base, "data");
  const backupRoot = path.join(base, "backups");
  await fs.mkdir(storageRoot);
  await fs.mkdir(backupRoot);
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const key = Buffer.alloc(32, 11);
  const encryption = createNativeStorageEncryption({ keyProvider: () => key });
  const disk = createNativeFileStorage({ rootDir: storageRoot });
  const storage = createEncryptedNativeFileStorage({ storage: disk, encryption });
  const backup = createNativeStorageBackup({ storageRoot, backupRoot, encryption });
  return { storageRoot, backupRoot, storage, disk, backup };
}

test("backup requires separated absolute storage and backup roots", () => {
  const encryption = createNativeStorageEncryption({ keyProvider: () => Buffer.alloc(32, 1) });
  assert.throws(() => createNativeStorageBackup({ storageRoot: "/tmp/data", backupRoot: "/tmp/data/backups", encryption }),
    { code: "N_STORAGE_BACKUP_ROOT_OVERLAP" });
  assert.throws(() => createNativeStorageBackup({ storageRoot: "relative", backupRoot: "/tmp/backups", encryption }),
    { code: "N_STORAGE_BACKUP_ROOT_INVALID" });
});

test("creates an encrypted backup and restores encrypted objects into an empty root", async t => {
  const f = await fixture(t);
  const first = await f.storage.put("42", { name: "note.txt", contentType: "text/plain", data: Buffer.from("backup content") });
  const result = await f.backup.createBackup();
  assert.equal(result.objectCount, 1);
  const backupBytes = await fs.readFile(result.path);
  assert.notEqual(backupBytes.toString("utf8").includes("backup content"), true);

  const restoreRoot = path.join(path.dirname(f.storageRoot), "restored");
  const restore = createNativeStorageBackup({
    storageRoot: restoreRoot,
    backupRoot: f.backupRoot,
    encryption: createNativeStorageEncryption({ keyProvider: () => Buffer.alloc(32, 11) })
  });
  const restored = await restore.restoreBackup(result.backupId);
  assert.equal(restored.restoredObjects, 1);
  const restoredDisk = createNativeFileStorage({ rootDir: restoreRoot });
  const restoredStorage = createEncryptedNativeFileStorage({
    storage: restoredDisk,
    encryption: createNativeStorageEncryption({ keyProvider: () => Buffer.alloc(32, 11) })
  });
  const file = await restoredStorage.get("42", first.id, first.storageKey);
  assert.equal(file.data.toString(), "backup content");
  const listed = await restoredStorage.list("42");
  assert.equal(listed[0].id, first.id);
  assert.equal(listed[0].storageKey, first.storageKey);
});

test("refuses plaintext objects and refuses restore into a non-empty target", async t => {
  const f = await fixture(t);
  await f.disk.put("7", { data: Buffer.from("legacy plaintext") });
  const legacy = await f.disk.list("7");
  await assert.rejects(f.backup.createBackup(), { code: "N_STORAGE_BACKUP_PLAINTEXT_BLOCKED" });
  await f.disk.remove("7", legacy[0].id);
  const saved = await f.storage.put("7", { data: Buffer.from("safe") });
  const backup = await f.backup.createBackup();
  await assert.rejects(f.backup.restoreBackup(backup.backupId), { code: "N_STORAGE_RESTORE_TARGET_NOT_EMPTY" });
  assert.ok(saved.id);
});

test("rejects unknown backup IDs and damaged backup files", async t => {
  const f = await fixture(t);
  await assert.rejects(f.backup.restoreBackup("../escape"), { code: "N_STORAGE_BACKUP_ID_INVALID" });
  const backup = await f.backup.createBackup();
  await fs.writeFile(backup.path, Buffer.from("damaged"));
  await assert.rejects(f.backup.restoreBackup(backup.backupId));
});

test("backup enforces bounded archive size", async t => {
  const f = await fixture(t);
  const limited = createNativeStorageBackup({
    storageRoot: f.storageRoot,
    backupRoot: f.backupRoot,
    encryption: createNativeStorageEncryption({ keyProvider: () => Buffer.alloc(32, 11) }),
    maxBackupBytes: 1024
  });
  await f.storage.put("3", { data: Buffer.alloc(900) });
  await assert.rejects(limited.createBackup(), { code: "N_STORAGE_BACKUP_TOO_LARGE" });
});
test("supports an empty encrypted backup and atomic empty restore", async t => {
  const f = await fixture(t);
  const result = await f.backup.createBackup();
  assert.equal(result.objectCount, 0);
  const restoreRoot = path.join(path.dirname(f.storageRoot), "empty-restored");
  const restore = createNativeStorageBackup({
    storageRoot: restoreRoot,
    backupRoot: f.backupRoot,
    encryption: createNativeStorageEncryption({ keyProvider: () => Buffer.alloc(32, 11) })
  });
  const restored = await restore.restoreBackup(result.backupId);
  assert.equal(restored.restoredObjects, 0);
  assert.deepEqual(await fs.readdir(restoreRoot), []);
});

test("restore rejects symbolic-link backup files without following them", async t => {
  const f = await fixture(t);
  const saved = await f.storage.put("9", { data: Buffer.from("protected") });
  const backup = await f.backup.createBackup();
  const outside = path.join(path.dirname(f.backupRoot), "outside-backup.nbackup");
  await fs.copyFile(backup.path, outside);
  await fs.rm(backup.path);
  await fs.symlink(outside, backup.path);
  const restoreRoot = path.join(path.dirname(f.storageRoot), "symlink-restore");
  const restore = createNativeStorageBackup({
    storageRoot: restoreRoot,
    backupRoot: f.backupRoot,
    encryption: createNativeStorageEncryption({ keyProvider: () => Buffer.alloc(32, 11) })
  });
  await assert.rejects(restore.restoreBackup(backup.backupId), {
    code: "N_STORAGE_BACKUP_PATH_UNSAFE"
  });
  assert.equal((await fs.readFile(outside)).length > 0, true);
  assert.ok(saved.id);
  assert.equal(await fs.stat(restoreRoot).then(() => true, error => error.code === "ENOENT"), true);
});
