"use strict";

const crypto = require("node:crypto");

function createEncryptedNativeFileStorage({ storage, encryption } = {}) {
  if (!storage || !["put", "get", "list", "remove", "usage"].every(name => typeof storage[name] === "function")) {
    throw new Error("An initialized native file storage adapter is required.");
  }
  if (!encryption || typeof encryption.encrypt !== "function" || typeof encryption.decrypt !== "function" ||
      !String(encryption.activeKeyId || "")) {
    throw new Error("An initialized native storage encryption adapter is required.");
  }

  async function put(userId, input = {}) {
    const data = Buffer.isBuffer(input.data) ? input.data :
      input.data instanceof Uint8Array ? Buffer.from(input.data) : null;
    if (!data || data.length === 0) {
      const error = new Error("A non-empty Buffer or Uint8Array is required.");
      error.code = "N_STORAGE_DATA_INVALID";
      throw error;
    }
    const id = input.id ? String(input.id) : crypto.randomUUID();
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) {
      const error = new Error("Invalid stable storage object identifier.");
      error.code = "N_STORAGE_ID_INVALID";
      throw error;
    }
    const encrypted = encryption.encrypt(data, { userId, objectId: id });
    const stored = await storage.put(userId, {
      id,
      name: input.name,
      contentType: input.contentType,
      data: encrypted,
      originalBytes: data.length,
      encrypted: true,
      keyId: encryption.activeKeyId
    });
    return {
      ...stored,
      bytes: data.length,
      storedBytes: stored.bytes,
      encrypted: true,
      keyId: encryption.activeKeyId
    };
  }

  async function get(userId, objectId) {
    const stored = await storage.get(userId, objectId);
    if (!stored) return null;
    if (stored.metadata.encrypted !== true || !stored.metadata.keyId) {
      const error = new Error("Refusing to return an unencrypted object through the encrypted storage adapter.");
      error.code = "N_STORAGE_ENCRYPTION_REQUIRED";
      throw error;
    }
    const data = encryption.decrypt(stored.data, { userId, objectId });
    if (Number.isSafeInteger(stored.metadata.originalBytes) && data.length !== stored.metadata.originalBytes) {
      const error = new Error("Decrypted object length does not match stored metadata.");
      error.code = "N_STORAGE_INTEGRITY_FAILED";
      throw error;
    }
    return {
      metadata: {
        ...stored.metadata,
        bytes: data.length,
        storedBytes: stored.metadata.bytes,
        encrypted: true
      },
      data
    };
  }

  async function list(userId) {
    const objects = await storage.list(userId);
    return objects.map(item => ({
      ...item,
      bytes: Number.isSafeInteger(item.originalBytes) ? item.originalBytes : item.bytes,
      storedBytes: item.bytes,
      encrypted: item.encrypted === true
    }));
  }

  async function remove(userId, objectId) {
    return storage.remove(userId, objectId);
  }

  async function usage(userId) {
    const [physical, objects] = await Promise.all([storage.usage(userId), storage.list(userId)]);
    return {
      ...physical,
      storedBytes: physical.usedBytes,
      logicalBytes: objects.reduce((sum, item) =>
        sum + (Number.isSafeInteger(item.originalBytes) ? item.originalBytes : item.bytes), 0),
      encryptedObjects: objects.filter(item => item.encrypted === true).length
    };
  }

  return Object.freeze({ put, get, list, remove, usage, encrypted: true });
}

module.exports = { createEncryptedNativeFileStorage };
