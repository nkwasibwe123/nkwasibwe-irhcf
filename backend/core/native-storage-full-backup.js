"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { validateSnapshot } = require("./native-storage-database-backup");

function fullBackupError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function createNativeStorageFullBackup({ fileBackup, databaseBackup, encryption, backupRoot, storageRoot, snapshotLock = null } = {}) {
  if (!fileBackup || typeof fileBackup.createBackup !== "function" || typeof fileBackup.restoreBackup !== "function") {
    throw new Error("Full backup requires a native file backup adapter.");
  }
  if (!databaseBackup || typeof databaseBackup.snapshot !== "function" || typeof databaseBackup.restore !== "function") {
    throw new Error("Full backup requires a native database metadata backup adapter.");
  }
  if (!encryption || typeof encryption.encrypt !== "function" || typeof encryption.decrypt !== "function") {
    throw new Error("Full backup requires authenticated encryption.");
  }
  if (!path.isAbsolute(String(backupRoot || "")) || !path.isAbsolute(String(storageRoot || ""))) {
    throw fullBackupError("Full backup roots must be absolute paths.", "N_STORAGE_FULL_BACKUP_ROOT_INVALID");
  }
  const root = path.resolve(backupRoot);
  const dataRoot = path.resolve(storageRoot);

  const withBackupLock = task => snapshotLock && typeof snapshotLock.withBackupLock === "function"
    ? snapshotLock.withBackupLock(task) : task();

  async function createBackup() {
    return withBackupLock(async () => {
    const files = await fileBackup.createBackup();
    const metadataPath = path.join(root, files.backupId + ".nmeta");
    const temporaryPath = path.join(root, "." + files.backupId + ".nmeta.tmp");
    try {
      const snapshot = await databaseBackup.snapshot();
      const payload = Buffer.from(JSON.stringify(validateSnapshot(snapshot)), "utf8");
      const encrypted = encryption.encrypt(payload, { userId: "backup", objectId: files.backupId });
      await fs.writeFile(temporaryPath, encrypted, { flag: "wx", mode: 0o600 });
      await fs.rename(temporaryPath, metadataPath);
      return {
        backupId: files.backupId,
        fileBackup: files,
        metadataBackup: metadataPath,
        encryptedMetadataBytes: encrypted.length
      };
    } catch (error) {
      await fs.rm(temporaryPath, { force: true }).catch(() => {});
      await fs.rm(metadataPath, { force: true }).catch(() => {});
      await fs.rm(files.path, { force: true }).catch(() => {});
      throw error;
    }
    });
  }

  async function restoreBackup(backupId) {
    return withBackupLock(async () => {
    const id = String(backupId || "");
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) {
      throw fullBackupError("Invalid full backup identifier.", "N_STORAGE_FULL_BACKUP_ID_INVALID");
    }
    const metadataPath = path.join(root, id + ".nmeta");
    let snapshot;
    try {
      const encrypted = await fs.readFile(metadataPath);
      const plaintext = encryption.decrypt(encrypted, { userId: "backup", objectId: id });
      snapshot = validateSnapshot(JSON.parse(plaintext.toString("utf8")));
    } catch (error) {
      if (error.code?.startsWith("N_STORAGE_")) throw error;
      throw fullBackupError("Encrypted metadata backup is missing, damaged, or unauthentic.", "N_STORAGE_FULL_BACKUP_METADATA_INVALID");
    }

    // Restore files before metadata so every committed metadata row has content.
    // Do not automatically delete the restored file tree if database restore throws:
    // a network failure during COMMIT can leave the transaction outcome ambiguous.
    // Preserving ciphertext is safer than creating committed metadata with missing blobs;
    // an operator can inspect the empty-target database and reconcile a partial restore.
    const fileResult = await fileBackup.restoreBackup(id);
    const databaseResult = await databaseBackup.restore(snapshot);
    return { backupId: id, fileResult, databaseResult };
    });
  }

  async function pruneBackups({ keepLast = 3, maxBackups = 10, maxAgeMs = 30 * 24 * 60 * 60 * 1000, now = Date.now() } = {}) {
    const keep = Number(keepLast);
    const maximum = Number(maxBackups);
    const ageLimit = Number(maxAgeMs);
    const clock = Number(now);
    if (!Number.isSafeInteger(keep) || keep < 1 || !Number.isSafeInteger(maximum) ||
        maximum < keep || maximum > 1000 || !Number.isSafeInteger(ageLimit) || ageLimit < 0 ||
        !Number.isFinite(clock)) {
      throw fullBackupError("Invalid native storage backup retention policy.", "N_STORAGE_BACKUP_RETENTION_INVALID");
    }
    return withBackupLock(async () => {
      await fs.mkdir(root, { recursive: true, mode: 0o700 });
      const realRoot = await fs.realpath(root);
      if (realRoot !== root) {
        throw fullBackupError("Backup root must not resolve through a symlink.", "N_STORAGE_FULL_BACKUP_PATH_UNSAFE");
      }
      const entries = await fs.readdir(root, { withFileTypes: true });
      const names = new Set(entries.filter(entry => entry.isFile()).map(entry => entry.name));
      const complete = [];
      for (const name of names) {
        const match = /^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\\.nmeta$/i.exec(name);
        if (!match) continue;
        const id = match[1];
        const fileName = id + ".nbackup";
        if (!names.has(fileName)) continue;
        const [metadataStat, fileStat] = await Promise.all([
          fs.stat(path.join(root, name)),
          fs.stat(path.join(root, fileName))
        ]);
        complete.push({ id, metadataName: name, fileName, modifiedAt: Math.max(metadataStat.mtimeMs, fileStat.mtimeMs) });
      }
      complete.sort((a, b) => b.modifiedAt - a.modifiedAt || a.id.localeCompare(b.id));
      const removed = [];
      for (let index = keep; index < complete.length; index += 1) {
        const item = complete[index];
        const expired = clock - item.modifiedAt > ageLimit;
        const overLimit = index >= maximum;
        if (!expired && !overLimit) continue;
        await fs.rm(path.join(root, item.metadataName), { force: false });
        await fs.rm(path.join(root, item.fileName), { force: false });
        removed.push(item.id);
      }
      return {
        completeBackups: complete.length,
        retainedBackups: complete.length - removed.length,
        removedBackupIds: removed,
        ignoredIncompleteEntries: entries.length - complete.length * 2
      };
    });
  }

  return Object.freeze({ createBackup, restoreBackup, pruneBackups });
}

module.exports = { createNativeStorageFullBackup };
