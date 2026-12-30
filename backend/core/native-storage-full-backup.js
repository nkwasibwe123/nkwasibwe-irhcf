"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const fsConstants = require("node:fs").constants;
const path = require("node:path");
const MAX_BACKUP_MIGRATION_BYTES = 256 * 1024 * 1024;
const { validateSnapshot } = require("./native-storage-database-backup");

function fullBackupError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function readBoundedRegularFile(filePath, maxBytes) {
  let handle;
  try {
    handle = await fs.open(filePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes) {
      throw fullBackupError("Backup metadata must be a bounded regular file.", "N_STORAGE_FULL_BACKUP_METADATA_INVALID");
    }
    return await handle.readFile();
  } catch (error) {
    if (error.code === "ELOOP") {
      throw fullBackupError("Backup metadata must not be a symbolic link.", "N_STORAGE_FULL_BACKUP_PATH_UNSAFE");
    }
    throw error;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

function createNativeStorageFullBackup({ fileBackup, databaseBackup, encryption, backupRoot, storageRoot, snapshotLock = null, maxMigrationBytes = MAX_BACKUP_MIGRATION_BYTES } = {}) {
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
  const migrationLimit = Number(maxMigrationBytes);
  if (!Number.isSafeInteger(migrationLimit) || migrationLimit < 1024) {
    throw fullBackupError("Backup migration byte limit must be at least 1024 bytes.", "N_STORAGE_BACKUP_MIGRATION_LIMIT_INVALID");
  }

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
      const encrypted = await readBoundedRegularFile(metadataPath, migrationLimit);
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

  async function migrateBackupEncryptionKey(backupId, { targetKeyId } = {}) {
    return withBackupLock(async () => {
      const id = String(backupId || "");
      const target = String(targetKeyId || "");
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) {
        throw fullBackupError("Invalid full backup identifier.", "N_STORAGE_FULL_BACKUP_ID_INVALID");
      }
      if (!/^[a-zA-Z0-9_-]{1,40}$/.test(target)) {
        throw fullBackupError("A valid target backup key ID is required.", "N_STORAGE_KEY_ID_INVALID");
      }
      await fs.mkdir(root, { recursive: true, mode: 0o700 });
      const realRoot = await fs.realpath(root);
      if (realRoot !== root) {
        throw fullBackupError("Backup root must not resolve through a symlink.", "N_STORAGE_FULL_BACKUP_PATH_UNSAFE");
      }

      const entries = [
        { name: id + ".nbackup", kind: "file" },
        { name: id + ".nmeta", kind: "metadata" }
      ];
      const prepared = [];
      // Validate the complete pair before changing either member. The configured key
      // provider must retain both source and target keys throughout this operation.
      for (const entry of entries) {
        const sourcePath = path.join(root, entry.name);
        // Open without following symlinks and bound memory use before reading.
        let sourceHandle;
        let original;
        try {
          sourceHandle = await fs.open(sourcePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
          const sourceStat = await sourceHandle.stat();
          if (!sourceStat.isFile() || sourceStat.size < 1 || sourceStat.size > migrationLimit) {
            throw fullBackupError("Backup pair member is not a bounded regular file.", "N_STORAGE_BACKUP_MIGRATION_FILE_INVALID");
          }
          original = await sourceHandle.readFile();
        } catch (error) {
          if (error.code === "ELOOP") {
            throw fullBackupError("Backup pair must not contain symbolic links.", "N_STORAGE_FULL_BACKUP_PATH_UNSAFE");
          }
          throw error;
        } finally {
          if (sourceHandle) await sourceHandle.close().catch(() => {});
        }
        const plaintext = encryption.decrypt(original, { userId: "backup", objectId: id });
        let parsed;
        try { parsed = JSON.parse(plaintext.toString("utf8")); }
        catch {
          throw fullBackupError("Backup pair contains an invalid authenticated payload.", "N_STORAGE_BACKUP_INVALID");
        }
        if (entry.kind === "file" &&
            (parsed?.format !== "NKWASIBWE_IRHCF_NATIVE_STORAGE_BACKUP" || parsed.backupId !== id)) {
          throw fullBackupError("Encrypted file backup manifest does not match its identifier.", "N_STORAGE_BACKUP_INVALID");
        }
        if (entry.kind === "metadata") validateSnapshot(parsed);
        const replacement = encryption.encrypt(plaintext, {
          userId: "backup", objectId: id, keyId: target
        });
        if (replacement.length > migrationLimit) {
          throw fullBackupError("Re-encrypted backup exceeds the migration byte limit.", "N_STORAGE_BACKUP_TOO_LARGE");
        }
        const verified = encryption.decrypt(replacement, { userId: "backup", objectId: id });
        if (!verified.equals(plaintext)) {
          throw fullBackupError("Re-encrypted backup verification failed.", "N_STORAGE_BACKUP_REENCRYPT_VERIFY_FAILED");
        }
        prepared.push({ ...entry, sourcePath, replacement });
      }

      const migrated = [];
      for (const entry of prepared) {
        const temporaryPath = path.join(root, "." + id + "." + entry.kind + "." + crypto.randomUUID() + ".rekey.tmp");
        let handle;
        try {
          handle = await fs.open(temporaryPath, "wx", 0o600);
          await handle.writeFile(entry.replacement);
          await handle.sync();
          await handle.close();
          handle = null;
          // Atomic per-file replacement: a crash can leave a mixed-key pair, but both
          // remain readable while both keys are retained; rerunning safely completes it.
          await fs.rename(temporaryPath, entry.sourcePath);
          const directory = await fs.open(root, "r");
          try { await directory.sync(); } finally { await directory.close(); }
          migrated.push(entry.name);
        } catch (error) {
          if (handle) await handle.close().catch(() => {});
          await fs.rm(temporaryPath, { force: true }).catch(() => {});
          throw error;
        }
      }
      return { backupId: id, targetKeyId: target, migratedFiles: migrated };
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
        const match = /^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.nmeta$/i.exec(name);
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

  return Object.freeze({ createBackup, restoreBackup, migrateBackupEncryptionKey, pruneBackups });
}

module.exports = { createNativeStorageFullBackup, MAX_BACKUP_MIGRATION_BYTES, readBoundedRegularFile };
