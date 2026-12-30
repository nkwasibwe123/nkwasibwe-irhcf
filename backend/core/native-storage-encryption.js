"use strict";

const crypto = require("node:crypto");
const { safeUserId } = require("./native-file-storage");

const MAGIC = Buffer.from("IRHCFNSE", "ascii");
const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

function encryptionError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function parseKey(value) {
  if (Buffer.isBuffer(value) && value.length === KEY_BYTES) return Buffer.from(value);
  if (typeof value === "string") {
    const encoded = value.trim();
    if (/^[A-Za-z0-9_-]{43}$/.test(encoded)) {
      const decoded = Buffer.from(encoded, "base64url");
      if (decoded.length === KEY_BYTES) return decoded;
    }
  }
  throw encryptionError("Native storage requires a 32-byte encryption key.", "N_STORAGE_KEY_INVALID");
}

function createNativeStorageEncryption({ keyProvider, keyId = "local-v1" } = {}) {
  if (typeof keyProvider !== "function") {
    throw encryptionError("An explicit key provider is required.", "N_STORAGE_KEY_PROVIDER_REQUIRED");
  }
  const activeKeyId = String(keyId || "").trim();
  if (!/^[a-zA-Z0-9_-]{1,40}$/.test(activeKeyId)) {
    throw encryptionError("Invalid native storage key identifier.", "N_STORAGE_KEY_ID_INVALID");
  }

  function getKey(id) {
    const key = keyProvider(id);
    if (key && typeof key.then === "function") {
      throw encryptionError("Asynchronous key providers are not supported by this adapter.", "N_STORAGE_KEY_PROVIDER_ASYNC");
    }
    return parseKey(key);
  }

  function aad(userId, id) {
    const user = safeUserId(userId);
    const objectId = String(id || "").trim();
    if (!/^[a-f0-9-]{36}$/i.test(objectId)) {
      throw encryptionError("A valid object identifier is required.", "N_STORAGE_OBJECT_ID_INVALID");
    }
    return Buffer.from(["NKWASIBWE-IRHCF-NATIVE-STORAGE", String(VERSION), user, objectId].join("\n"));
  }

  function encrypt(buffer, { userId, objectId, keyId = activeKeyId } = {}) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw encryptionError("A non-empty Buffer is required.", "N_STORAGE_DATA_INVALID");
    }
    const selectedKeyId = String(keyId || "");
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(selectedKeyId)) {
      throw encryptionError("Invalid encryption key identifier.", "N_STORAGE_KEY_ID_INVALID");
    }
    const nonce = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv("aes-256-gcm", getKey(selectedKeyId), nonce);
    cipher.setAAD(aad(userId, objectId));
    const ciphertext = Buffer.concat([cipher.update(buffer), cipher.final()]);
    const tag = cipher.getAuthTag();
    const keyIdBytes = Buffer.from(selectedKeyId, "utf8");
    if (keyIdBytes.length > 40) throw encryptionError("Key identifier is too long.", "N_STORAGE_KEY_ID_INVALID");
    return Buffer.concat([MAGIC, Buffer.from([VERSION, keyIdBytes.length]), keyIdBytes, nonce, tag, ciphertext]);
  }

  function decrypt(envelope, { userId, objectId } = {}) {
    if (!Buffer.isBuffer(envelope) || envelope.length < MAGIC.length + 2 + IV_BYTES + TAG_BYTES + 1 ||
        !envelope.subarray(0, MAGIC.length).equals(MAGIC)) {
      throw encryptionError("Invalid native storage encrypted object.", "N_STORAGE_ENVELOPE_INVALID");
    }
    let offset = MAGIC.length;
    const version = envelope[offset++];
    const keyIdLength = envelope[offset++];
    if (version !== VERSION || keyIdLength < 1 || keyIdLength > 40 ||
        envelope.length < MAGIC.length + 2 + keyIdLength + IV_BYTES + TAG_BYTES + 1) {
      throw encryptionError("Unsupported native storage envelope version.", "N_STORAGE_ENVELOPE_VERSION");
    }
    const envelopeKeyId = envelope.subarray(offset, offset + keyIdLength).toString("utf8");
    offset += keyIdLength;
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(envelopeKeyId)) {
      throw encryptionError("Invalid encrypted object key identifier.", "N_STORAGE_ENVELOPE_INVALID");
    }
    const nonce = envelope.subarray(offset, offset + IV_BYTES);
    offset += IV_BYTES;
    const tag = envelope.subarray(offset, offset + TAG_BYTES);
    offset += TAG_BYTES;
    const ciphertext = envelope.subarray(offset);
    try {
      const decipher = crypto.createDecipheriv("aes-256-gcm", getKey(envelopeKeyId), nonce);
      decipher.setAAD(aad(userId, objectId));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw encryptionError("Native storage decryption or authentication failed.", "N_STORAGE_DECRYPT_FAILED");
    }
  }

  return Object.freeze({ encrypt, decrypt, activeKeyId });
}

module.exports = { createNativeStorageEncryption, parseKey };
