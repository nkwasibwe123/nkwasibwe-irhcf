"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;
const DEFAULT_USER_QUOTA_BYTES = 100 * 1024 * 1024;
const DEFAULT_MAX_FILES_PER_USER = 1000;
const ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9-]{27}$/i;

function storageError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function safeDisplayName(value) {
  const name = path.basename(String(value || "file").replace(/\\/g, "/"))
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 180);
  return name || "file";
}

function safeUserId(value) {
  const id = String(value ?? "").trim();
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) {
    throw storageError("A valid user identifier is required.", "N_STORAGE_USER_INVALID");
  }
  return id;
}

function validateId(value) {
  const id = String(value || "").trim();
  if (!ID_PATTERN.test(id)) throw storageError("Invalid storage object identifier.", "N_STORAGE_ID_INVALID");
  return id;
}

function inside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function createNativeFileStorage({
  rootDir = process.env.IRHCF_NATIVE_STORAGE_DIR || "",
  maxFileBytes = DEFAULT_MAX_FILE_BYTES,
  userQuotaBytes = DEFAULT_USER_QUOTA_BYTES,
  maxFilesPerUser = DEFAULT_MAX_FILES_PER_USER
} = {}) {
  const root = String(rootDir || "").trim();
  if (!root || !path.isAbsolute(root)) {
    throw storageError("Native storage requires an explicit absolute root directory.", "N_STORAGE_ROOT_REQUIRED");
  }
  const limits = {
    maxFileBytes: Number(maxFileBytes),
    userQuotaBytes: Number(userQuotaBytes),
    maxFilesPerUser: Number(maxFilesPerUser)
  };
  for (const [key, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw storageError(`Invalid storage limit: ${key}`, "N_STORAGE_LIMIT_INVALID");
    }
  }

  const rootPath = path.resolve(root);
  const locks = new Map();

  async function ensureRoot() {
    await fs.mkdir(rootPath, { recursive: true, mode: 0o700 });
    const real = await fs.realpath(rootPath);
    if (real !== rootPath) {
      throw storageError("Storage root must not resolve through a symlink.", "N_STORAGE_ROOT_UNSAFE");
    }
    return real;
  }

  function userDirectory(userId) {
    const user = safeUserId(userId);
    return path.join(rootPath, user);
  }

  async function withUserLock(userId, operation) {
    const user = safeUserId(userId);
    const previous = locks.get(user) || Promise.resolve();
    let release;
    const current = new Promise(resolve => { release = resolve; });
    const queued = previous.then(() => current);
    locks.set(user, queued);
    await previous;
    try {
      return await operation(user);
    } finally {
      release();
      if (locks.get(user) === queued) locks.delete(user);
    }
  }

  async function readMetadata(directory, id) {
    const metadataPath = path.join(directory, `${id}.json`);
    try {
      const raw = await fs.readFile(metadataPath, "utf8");
      const metadata = JSON.parse(raw);
      if (metadata.id !== id || !Number.isSafeInteger(metadata.bytes) || metadata.bytes < 0) {
        throw storageError("Stored metadata is invalid.", "N_STORAGE_METADATA_INVALID");
      }
      return metadata;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  async function listInternal(directory) {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
    const output = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const id = entry.name.slice(0, -5);
      if (!ID_PATTERN.test(id)) continue;
      const metadata = await readMetadata(directory, id);
      if (metadata) output.push(metadata);
    }
    return output.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  async function put(userId, input = {}) {
    const user = safeUserId(userId);
    const buffer = Buffer.isBuffer(input.data) ? input.data :
      input.data instanceof Uint8Array ? Buffer.from(input.data) : null;
    if (!buffer || buffer.length === 0) {
      throw storageError("A non-empty Buffer or Uint8Array is required.", "N_STORAGE_DATA_INVALID");
    }
    if (buffer.length > limits.maxFileBytes) {
      throw storageError("File exceeds the configured per-file limit.", "N_STORAGE_FILE_TOO_LARGE");
    }
    return withUserLock(user, async () => {
      await ensureRoot();
      const directory = userDirectory(user);
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const realDirectory = await fs.realpath(directory);
      if (!inside(rootPath, realDirectory) || realDirectory !== directory) {
        throw storageError("User storage directory is unsafe.", "N_STORAGE_PATH_UNSAFE");
      }
      const existing = await listInternal(directory);
      const totalBytes = existing.reduce((sum, item) => sum + item.bytes, 0);
      if (existing.length >= limits.maxFilesPerUser) {
        throw storageError("User file-count quota has been reached.", "N_STORAGE_FILE_QUOTA");
      }
      if (totalBytes + buffer.length > limits.userQuotaBytes) {
        throw storageError("User storage quota would be exceeded.", "N_STORAGE_QUOTA_EXCEEDED");
      }

      const id = input.id ? validateId(input.id) : crypto.randomUUID();
      const metadata = {
        id,
        objectId: input.objectId ? validateId(input.objectId) : id,
        userId: user,
        name: safeDisplayName(input.name),
        contentType: String(input.contentType || "application/octet-stream").slice(0, 120),
        bytes: buffer.length,
        originalBytes: Number.isSafeInteger(input.originalBytes) && input.originalBytes >= 0 ? input.originalBytes : buffer.length,
        encrypted: input.encrypted === true,
        keyId: input.keyId ? String(input.keyId).slice(0, 40) : null,
        sha256: crypto.createHash("sha256").update(buffer).digest("hex"),
        createdAt: new Date().toISOString()
      };
      const dataPath = path.join(directory, `${id}.blob`);
      const metadataPath = path.join(directory, `${id}.json`);
      const tempToken = crypto.randomUUID();
      const dataTemp = path.join(directory, `.${id}.${tempToken}.blob.tmp`);
      const metadataTemp = path.join(directory, `.${id}.${tempToken}.json.tmp`);
      let dataPublished = false;
      let metadataPublished = false;
      try {
        await fs.writeFile(dataTemp, buffer, { flag: "wx", mode: 0o600 });
        // Hard-link publication is atomic and exclusive: a stale retry cannot
        // replace a generation that another worker has already published.
        await fs.link(dataTemp, dataPath);
        dataPublished = true;
        await fs.rm(dataTemp, { force: true });
        await fs.writeFile(metadataTemp, JSON.stringify(metadata), { flag: "wx", mode: 0o600 });
        await fs.link(metadataTemp, metadataPath);
        metadataPublished = true;
        await fs.rm(metadataTemp, { force: true });
      } catch (error) {
        await Promise.all([
          fs.rm(dataTemp, { force: true }),
          fs.rm(metadataTemp, { force: true }),
          ...(dataPublished ? [fs.rm(dataPath, { force: true })] : []),
          ...(metadataPublished ? [fs.rm(metadataPath, { force: true })] : [])
        ]);
        if (error.code === "EEXIST") {
          throw storageError("This physical storage generation is immutable and already exists.", "N_STORAGE_GENERATION_EXISTS");
        }
        throw error;
      }
      return { ...metadata };
    });
  }

  async function list(userId) {
    const user = safeUserId(userId);
    await ensureRoot();
    const directory = userDirectory(user);
    const realDirectory = await fs.realpath(directory).catch(error => error.code === "ENOENT" ? null : Promise.reject(error));
    if (!realDirectory) return [];
    if (!inside(rootPath, realDirectory) || realDirectory !== directory) {
      throw storageError("User storage directory is unsafe.", "N_STORAGE_PATH_UNSAFE");
    }
    return listInternal(directory);
  }

  async function get(userId, objectId) {
    const user = safeUserId(userId);
    const id = validateId(objectId);
    await ensureRoot();
    const directory = userDirectory(user);
    const realDirectory = await fs.realpath(directory).catch(error => error.code === "ENOENT" ? null : Promise.reject(error));
    if (!realDirectory) return null;
    if (!inside(rootPath, realDirectory) || realDirectory !== directory) {
      throw storageError("User storage directory is unsafe.", "N_STORAGE_PATH_UNSAFE");
    }
    const metadata = await readMetadata(directory, id);
    if (!metadata) return null;
    const dataPath = path.join(directory, `${id}.blob`);
    const data = await fs.readFile(dataPath);
    const digest = crypto.createHash("sha256").update(data).digest("hex");
    if (data.length !== metadata.bytes || digest !== metadata.sha256) {
      throw storageError("Stored object integrity check failed.", "N_STORAGE_INTEGRITY_FAILED");
    }
    return { metadata, data };
  }

  async function remove(userId, objectId) {
    const user = safeUserId(userId);
    const id = validateId(objectId);
    return withUserLock(user, async () => {
      await ensureRoot();
      const directory = userDirectory(user);
      const realDirectory = await fs.realpath(directory).catch(error => error.code === "ENOENT" ? null : Promise.reject(error));
      if (!realDirectory) return false;
      if (!inside(rootPath, realDirectory) || realDirectory !== directory) {
        throw storageError("User storage directory is unsafe.", "N_STORAGE_PATH_UNSAFE");
      }
      const metadata = await readMetadata(directory, id);
      if (!metadata) return false;
      await fs.rm(path.join(directory, `${id}.blob`), { force: true });
      await fs.rm(path.join(directory, `${id}.json`), { force: true });
      return true;
    });
  }

  async function usage(userId) {
    const files = await list(userId);
    return {
      fileCount: files.length,
      usedBytes: files.reduce((sum, item) => sum + item.bytes, 0),
      maxFileBytes: limits.maxFileBytes,
      quotaBytes: limits.userQuotaBytes,
      maxFilesPerUser: limits.maxFilesPerUser
    };
  }

  return Object.freeze({ put, list, get, remove, usage, limits: Object.freeze({ ...limits }), rootDir: rootPath });
}

module.exports = {
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_USER_QUOTA_BYTES,
  DEFAULT_MAX_FILES_PER_USER,
  createNativeFileStorage,
  safeDisplayName,
  safeUserId
};
