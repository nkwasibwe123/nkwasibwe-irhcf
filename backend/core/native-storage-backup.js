"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const fsConstants = require("node:fs").constants;
const { createNativeFileStorage, safeUserId } = require("./native-file-storage");

const BACKUP_FORMAT = "NKWASIBWE_IRHCF_NATIVE_STORAGE_BACKUP";
const BACKUP_VERSION = 1;
const DEFAULT_MAX_BACKUP_BYTES = 64 * 1024 * 1024;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function backupError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isWithin(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function readBoundedRegularFile(filePath, maxBytes) {
  let handle;
  try {
    handle = await fs.open(filePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes) {
      throw backupError("Backup must be a bounded regular file.", "N_STORAGE_BACKUP_FILE_INVALID");
    }
    return await handle.readFile();
  } catch (error) {
    if (error.code === "ELOOP") {
      throw backupError("Backup files must not be symbolic links.", "N_STORAGE_BACKUP_PATH_UNSAFE");
    }
    throw error;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

function validateRoots(storageRoot, backupRoot) {
  if (!path.isAbsolute(storageRoot) || !path.isAbsolute(backupRoot)) {
    throw backupError("Storage and backup roots must be absolute paths.", "N_STORAGE_BACKUP_ROOT_INVALID");
  }
  const source = path.resolve(storageRoot);
  const target = path.resolve(backupRoot);
  if (isWithin(source, target) || isWithin(target, source)) {
    throw backupError("Backup root must be separate from and outside the storage root.", "N_STORAGE_BACKUP_ROOT_OVERLAP");
  }
  return { source, target };
}

function createNativeStorageBackup({
  storageRoot,
  backupRoot,
  encryption,
  maxBackupBytes = DEFAULT_MAX_BACKUP_BYTES
} = {}) {
  const roots = validateRoots(String(storageRoot || ""), String(backupRoot || ""));
  if (!encryption || typeof encryption.encrypt !== "function" || typeof encryption.decrypt !== "function") {
    throw backupError("An authenticated backup encryption adapter is required.", "N_STORAGE_BACKUP_ENCRYPTION_REQUIRED");
  }
  const maxBytes = Number(maxBackupBytes);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1024) {
    throw backupError("Invalid maximum backup size.", "N_STORAGE_BACKUP_LIMIT_INVALID");
  }

  const disk = createNativeFileStorage({ rootDir: roots.source, maxFileBytes: maxBytes,
    userQuotaBytes: maxBytes, maxFilesPerUser: 10000 });

  async function ensureBackupRoot() {
    await fs.mkdir(roots.target, { recursive: true, mode: 0o700 });
    const real = await fs.realpath(roots.target);
    if (real !== roots.target) throw backupError("Backup root must not resolve through a symlink.", "N_STORAGE_BACKUP_PATH_UNSAFE");
  }

  async function createBackup() {
    await ensureBackupRoot();
    await fs.mkdir(roots.source, { recursive: true, mode: 0o700 });
    const sourceReal = await fs.realpath(roots.source);
    if (sourceReal !== roots.source) throw backupError("Storage root must not resolve through a symlink.", "N_STORAGE_BACKUP_PATH_UNSAFE");
    const users = await fs.readdir(roots.source, { withFileTypes: true });
    const objects = [];
    let storedBytes = 0;

    for (const entry of users) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) {
        throw backupError("Storage root contains an unexpected or symbolic entry.", "N_STORAGE_BACKUP_PATH_UNSAFE");
      }
      const userId = safeUserId(entry.name);
      const directory = path.join(roots.source, entry.name);
      const realDirectory = await fs.realpath(directory);
      if (!isWithin(roots.source, realDirectory) || realDirectory !== directory) {
        throw backupError("A user storage directory is unsafe.", "N_STORAGE_BACKUP_PATH_UNSAFE");
      }
      const directoryEntries = await fs.readdir(directory, { withFileTypes: true });
      const knownFiles = new Set();
      for (const file of directoryEntries) {
        if (!file.isFile() || !/^[a-f0-9-]{36}\.(?:blob|json)$/i.test(file.name)) {
          throw backupError("Storage directory contains an unexpected or incomplete entry.", "N_STORAGE_BACKUP_SNAPSHOT_INCOMPLETE");
        }
        const objectId = file.name.slice(0, 36);
        const counterpart = objectId + (file.name.endsWith(".blob") ? ".json" : ".blob");
        knownFiles.add(file.name);
        if (!directoryEntries.some(candidate => candidate.isFile() && candidate.name === counterpart)) {
          throw backupError("Storage object is missing its metadata or content file.", "N_STORAGE_BACKUP_SNAPSHOT_INCOMPLETE");
        }
      }
      const metadataList = await disk.list(userId);
      if (metadataList.length * 2 !== knownFiles.size) {
        throw backupError("Storage directory contains unindexed or duplicate entries.", "N_STORAGE_BACKUP_SNAPSHOT_INCOMPLETE");
      }
      for (const metadata of metadataList) {
        const result = await disk.get(userId, metadata.id);
        if (!result) throw backupError("A listed storage object disappeared during backup.", "N_STORAGE_BACKUP_SNAPSHOT_INCOMPLETE");
        if (result.metadata.encrypted !== true || !result.metadata.keyId) {
          throw backupError("Backup refuses to include plaintext storage objects.", "N_STORAGE_BACKUP_PLAINTEXT_BLOCKED");
        }
        storedBytes += result.data.length;
        if (storedBytes > maxBytes) throw backupError("Backup exceeds the configured size limit.", "N_STORAGE_BACKUP_TOO_LARGE");
        objects.push({
          userId,
          metadata: result.metadata,
          data: result.data.toString("base64")
        });
      }
    }

    const backupId = crypto.randomUUID();
    const manifest = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      backupId,
      createdAt: new Date().toISOString(),
      objectCount: objects.length,
      storedBytes,
      objects
    };
    const payload = Buffer.from(JSON.stringify(manifest), "utf8");
    if (payload.length > maxBytes) throw backupError("Encrypted backup payload exceeds the configured size limit.", "N_STORAGE_BACKUP_TOO_LARGE");
    const encrypted = encryption.encrypt(payload, { userId: "backup", objectId: backupId });
    const destination = path.join(roots.target, backupId + ".nbackup");
    const temporary = path.join(roots.target, "." + backupId + ".tmp");
    try {
      await fs.writeFile(temporary, encrypted, { flag: "wx", mode: 0o600 });
      await fs.rename(temporary, destination);
    } catch (error) {
      await fs.rm(temporary, { force: true });
      throw error;
    }
    return { backupId, path: destination, objectCount: objects.length, storedBytes, encryptedBytes: encrypted.length };
  }

  async function restoreBackup(backupId) {
    const id = String(backupId || "");
    if (!UUID.test(id)) throw backupError("Invalid backup identifier.", "N_STORAGE_BACKUP_ID_INVALID");
    await ensureBackupRoot();
    const sourcePath = path.join(roots.target, id + ".nbackup");
    let encrypted;
    try {
      encrypted = await readBoundedRegularFile(sourcePath, maxBytes + 1024);
    } catch (error) {
      if (error.code === "N_STORAGE_BACKUP_FILE_INVALID") {
        throw backupError("Backup exceeds the configured size limit or is not a regular file.", "N_STORAGE_BACKUP_TOO_LARGE");
      }
      throw error;
    }
    let manifest;
    try {
      const plaintext = encryption.decrypt(encrypted, { userId: "backup", objectId: id });
      manifest = JSON.parse(plaintext.toString("utf8"));
    } catch (error) {
      if (error.code?.startsWith("N_STORAGE_")) throw error;
      throw backupError("Backup authentication or manifest parsing failed.", "N_STORAGE_BACKUP_INVALID");
    }
    if (!manifest || manifest.format !== BACKUP_FORMAT || manifest.version !== BACKUP_VERSION ||
        manifest.backupId !== id || !Array.isArray(manifest.objects) ||
        manifest.objectCount !== manifest.objects.length || manifest.objects.length > 10000 ||
        !Number.isSafeInteger(manifest.storedBytes) || manifest.storedBytes < 0) {
      throw backupError("Backup manifest is invalid or unsupported.", "N_STORAGE_BACKUP_INVALID");
    }

    const existing = await fs.readdir(roots.source).catch(error =>
      error.code === "ENOENT" ? null : Promise.reject(error));
    if (existing && existing.length) throw backupError("Restore target must be empty.", "N_STORAGE_RESTORE_TARGET_NOT_EMPTY");
    if (existing) throw backupError("Restore target directory must not already exist.", "N_STORAGE_RESTORE_TARGET_EXISTS");

    const validated = [];
    let totalBytes = 0;
    for (const item of manifest.objects) {
      const userId = safeUserId(item?.userId);
      const metadata = item?.metadata;
      if (!metadata || !UUID.test(String(metadata.id || "")) || metadata.userId !== userId ||
          metadata.encrypted !== true || !/^[a-zA-Z0-9_-]{1,40}$/.test(String(metadata.keyId || "")) ||
          !/^[a-f0-9]{64}$/i.test(String(metadata.sha256 || "")) ||
          !Number.isSafeInteger(metadata.originalBytes) || metadata.originalBytes < 1 ||
          typeof item.data !== "string") {
        throw backupError("Backup contains invalid object metadata.", "N_STORAGE_BACKUP_INVALID");
      }
      const data = Buffer.from(item.data, "base64");
      if (!data.length || data.toString("base64") !== item.data ||
          data.length !== Number(metadata.bytes) ||
          crypto.createHash("sha256").update(data).digest("hex") !== metadata.sha256) {
        throw backupError("Backup object integrity verification failed.", "N_STORAGE_BACKUP_INTEGRITY_FAILED");
      }
      totalBytes += data.length;
      if (totalBytes > maxBytes) throw backupError("Restore exceeds the configured size limit.", "N_STORAGE_BACKUP_TOO_LARGE");
      validated.push({ userId, metadata, data });
    }
    if (totalBytes !== manifest.storedBytes) {
      throw backupError("Backup manifest byte count does not match its objects.", "N_STORAGE_BACKUP_INTEGRITY_FAILED");
    }

    await fs.mkdir(path.dirname(roots.source), { recursive: true, mode: 0o700 });
    const stagingRoot = roots.source + ".restore-" + crypto.randomUUID();
    const stagingDisk = createNativeFileStorage({ rootDir: stagingRoot, maxFileBytes: maxBytes,
      userQuotaBytes: maxBytes, maxFilesPerUser: 10000 });
    await fs.mkdir(stagingRoot, { recursive: true, mode: 0o700 });
    const restored = [];
    try {
      for (const item of validated) {
        const saved = await stagingDisk.put(item.userId, {
          id: item.metadata.id,
          objectId: item.metadata.objectId || item.metadata.id,
          name: item.metadata.name,
          contentType: item.metadata.contentType,
          data: item.data,
          originalBytes: item.metadata.originalBytes,
          encrypted: true,
          keyId: item.metadata.keyId
        });
        restored.push(saved.id);
      }
      await fs.rename(stagingRoot, roots.source);
    } catch (error) {
      await fs.rm(stagingRoot, { recursive: true, force: true });
      throw error;
    }
    return { backupId: id, restoredObjects: restored.length, restoredIds: restored };
  }

  return Object.freeze({ createBackup, restoreBackup, roots: Object.freeze({ ...roots }), maxBackupBytes: maxBytes });
}

module.exports = { BACKUP_FORMAT, BACKUP_VERSION, DEFAULT_MAX_BACKUP_BYTES, createNativeStorageBackup, validateRoots, readBoundedRegularFile };
