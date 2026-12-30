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

  return Object.freeze({ createBackup, restoreBackup });
}

module.exports = { createNativeStorageFullBackup };
