"use strict";

const { validateUserId } = require("./native-storage-metadata");

function storageServiceError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function createNativeStorageService({ encryptedStorage, metadata } = {}) {
  if (!encryptedStorage || !["put", "get", "list", "remove"].every(name => typeof encryptedStorage[name] === "function")) {
    throw new Error("Native storage service requires encrypted file storage.");
  }
  if (!metadata || !["create", "get", "list", "markDeleted", "usage"].every(name => typeof metadata[name] === "function")) {
    throw new Error("Native storage service requires PostgreSQL metadata.");
  }

  const userLocks = new Map();

  async function withUserLock(userId, operation) {
    const key = String(validateUserId(userId));
    const previous = userLocks.get(key) || Promise.resolve();
    let release;
    const current = new Promise(resolve => { release = resolve; });
    const queued = previous.then(() => current);
    userLocks.set(key, queued);
    await previous;
    try {
      return await operation(key);
    } finally {
      release();
      if (userLocks.get(key) === queued) userLocks.delete(key);
    }
  }

  function publicObject(row) {
    return {
      id: row.id,
      name: row.display_name,
      contentType: row.content_type,
      bytes: Number(row.logical_bytes),
      storedBytes: Number(row.stored_bytes),
      encrypted: row.encrypted === true,
      keyId: row.key_id,
      createdAt: row.created_at
    };
  }

  async function put(userId, input = {}) {
    return withUserLock(userId, async owner => {
      const saved = await encryptedStorage.put(owner, input);
      try {
        const row = await metadata.create({
          userId: Number(owner),
          id: saved.id,
          name: saved.name,
          contentType: saved.contentType,
          logicalBytes: saved.bytes,
          storedBytes: saved.storedBytes,
          sha256: saved.sha256,
          keyId: saved.keyId
        });
        if (!row) throw storageServiceError("Storage metadata could not be committed.", "N_STORAGE_METADATA_COMMIT_FAILED");
        return publicObject(row);
      } catch (error) {
        // Compensate for a failed metadata commit. If cleanup itself fails,
        // the per-account reconciler removes the unindexed ciphertext later.
        await encryptedStorage.remove(owner, saved.id).catch(() => {});
        throw error;
      }
    });
  }

  async function get(userId, objectId) {
    const owner = String(validateUserId(userId));
    const row = await metadata.get(Number(owner), objectId);
    if (!row) return null;
    const stored = await encryptedStorage.get(owner, objectId);
    if (!stored) {
      throw storageServiceError("Metadata exists but encrypted content is missing.", "N_STORAGE_INTEGRITY_FAILED");
    }
    if (stored.metadata.sha256 !== row.sha256 ||
        Number(stored.metadata.originalBytes) !== Number(row.logical_bytes) ||
        Number(stored.metadata.storedBytes) !== Number(row.stored_bytes) ||
        stored.metadata.keyId !== row.key_id) {
      throw storageServiceError("Encrypted content does not match authoritative metadata.", "N_STORAGE_INTEGRITY_FAILED");
    }
    return { metadata: publicObject(row), data: stored.data };
  }

  async function list(userId, options = {}) {
    const owner = String(validateUserId(userId));
    const rows = await metadata.list(Number(owner), options);
    return rows.map(publicObject);
  }

  async function remove(userId, objectId) {
    return withUserLock(userId, async owner => {
      const row = await metadata.get(Number(owner), objectId);
      if (!row) return false;
      // PostgreSQL is authoritative: hide the object before deleting its blob.
      // A crash after this point leaves only an orphan, which reconcile() removes.
      const marked = await metadata.markDeleted(Number(owner), objectId);
      if (!marked) return false;
      await encryptedStorage.remove(owner, objectId);
      return true;
    });
  }

  async function usage(userId) {
    const owner = String(validateUserId(userId));
    return metadata.usage(Number(owner));
  }

  async function reconcile(userId, { limit = 100 } = {}) {
    return withUserLock(userId, async owner => {
      const batchLimit = Math.max(1, Math.min(500, Number(limit) || 100));
      const [rows, blobs] = await Promise.all([
        metadata.list(Number(owner), { limit: 200 }),
        encryptedStorage.list(owner)
      ]);
      // The metadata repository intentionally caps pages at 200. Never infer that\n      // rows beyond a truncated page are orphans; defer cleanup until a cursor-based\n      // full scan is available.\n      if (rows.length >= 200) {\n        return { examined: blobs.length, removedOrphans: 0, missingObjects: [], skipped: "metadata-scan-limit" };\n      }\n      const activeIds = new Set(rows.map(row => String(row.id)));
      const orphanIds = blobs.filter(item => !activeIds.has(String(item.id)))
        .slice(0, batchLimit).map(item => String(item.id));
      let removed = 0;
      for (const id of orphanIds) {
        if (await encryptedStorage.remove(owner, id)) removed += 1;
      }
      const blobIds = new Set(blobs.map(item => String(item.id)));
      const missingIds = rows.filter(row => !blobIds.has(String(row.id))).map(row => String(row.id));
      return { examined: blobs.length, removedOrphans: removed, missingObjects: missingIds };
    });
  }

  return Object.freeze({ put, get, list, remove, usage, reconcile });
}

module.exports = { createNativeStorageService };
