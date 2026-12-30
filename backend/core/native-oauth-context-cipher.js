"use strict";

const crypto = require("node:crypto");
const VERSION = "v1";
const AAD = Buffer.from("NKWASIBWE-IRHCF:NCC-GOOGLE-RECOVERY:OAUTH-CONTEXT:v1", "utf8");
const MAX_CONTEXT_BYTES = 16 * 1024;

function createNativeOAuthContextCipher({ keyring } = {}) {
  if (!keyring || typeof keyring.deriveKey !== "function") {
    throw new TypeError("The native IRHCF keyring is required.");
  }
  const key = keyring.deriveKey("oauth-context", { bytes: 32 });
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new TypeError("The native OAuth context key must be 32 bytes.");
  }

  function encryptPayload(value) {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
      throw new TypeError("OAuth context must be a plain object.");
    }
    const plaintext = Buffer.from(JSON.stringify(value), "utf8");
    if (!plaintext.length || plaintext.length > MAX_CONTEXT_BYTES) {
      throw new RangeError("OAuth context size is invalid.");
    }
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(AAD);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [VERSION, iv.toString("base64url"), tag.toString("base64url"), ciphertext.toString("base64url")].join(".");
  }

  function decryptPayload(envelope) {
    if (typeof envelope !== "string" || envelope.length > MAX_CONTEXT_BYTES * 2) {
      throw new TypeError("Encrypted OAuth context is invalid.");
    }
    const parts = envelope.split(".");
    if (parts.length !== 4 || parts[0] !== VERSION) {
      throw new TypeError("Encrypted OAuth context version is unsupported.");
    }
    const [, ivText, tagText, ciphertextText] = parts;
    if (!/^[A-Za-z0-9_-]{16}$/.test(ivText) ||
        !/^[A-Za-z0-9_-]{22}$/.test(tagText) ||
        !/^[A-Za-z0-9_-]+$/.test(ciphertextText)) {
      throw new TypeError("Encrypted OAuth context encoding is invalid.");
    }
    const iv = Buffer.from(ivText, "base64url");
    const tag = Buffer.from(tagText, "base64url");
    const ciphertext = Buffer.from(ciphertextText, "base64url");
    if (iv.length !== 12 || tag.length !== 16 || !ciphertext.length || ciphertext.length > MAX_CONTEXT_BYTES) {
      throw new TypeError("Encrypted OAuth context size is invalid.");
    }
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    if (!plaintext.length || plaintext.length > MAX_CONTEXT_BYTES) {
      throw new TypeError("Decrypted OAuth context size is invalid.");
    }
    const value = JSON.parse(plaintext.toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new TypeError("Decrypted OAuth context must be an object.");
    }
    return value;
  }

  return Object.freeze({ encryptPayload, decryptPayload });
}

module.exports = { createNativeOAuthContextCipher, VERSION, MAX_CONTEXT_BYTES };
