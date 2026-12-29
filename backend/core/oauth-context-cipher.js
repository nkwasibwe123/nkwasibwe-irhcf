"use strict";

const crypto = require("node:crypto");

const KEY_ENV = "IRHCF_OAUTH_CONTEXT_ENCRYPTION_KEY";
const VERSION = "v1";
const MAX_PLAINTEXT_BYTES = 8192;

function decodeKey(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) {
    throw Object.assign(new Error(`${KEY_ENV} must be a base64url-encoded 32-byte key.`), { code: "OAUTH_ENCRYPTION_KEY_INVALID" });
  }
  const key = Buffer.from(value, "base64url");
  if (key.length !== 32 || key.toString("base64url") !== value) {
    throw Object.assign(new Error(`${KEY_ENV} must be a canonical base64url-encoded 32-byte key.`), { code: "OAUTH_ENCRYPTION_KEY_INVALID" });
  }
  return key;
}

function createOAuthContextCipher({ key = process.env[KEY_ENV] } = {}) {
  const secret = decodeKey(key);

  function encryptPayload(value) {
    const plaintext = Buffer.from(JSON.stringify(value), "utf8");
    if (!plaintext.length || plaintext.length > MAX_PLAINTEXT_BYTES) {
      throw Object.assign(new Error("OAuth context payload is outside the allowed size."), { code: "OAUTH_CONTEXT_SIZE_INVALID" });
    }
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", secret, iv, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(`nkwasibwe-irhcf:oauth-context:${VERSION}`, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [VERSION, iv.toString("base64url"), tag.toString("base64url"), ciphertext.toString("base64url")].join(".");
  }

  function decryptPayload(envelope) {
    if (typeof envelope !== "string" || envelope.length > 16_384) {
      throw Object.assign(new Error("OAuth context envelope is invalid."), { code: "OAUTH_CONTEXT_ENVELOPE_INVALID" });
    }
    const parts = envelope.split(".");
    if (parts.length !== 4 || parts[0] !== VERSION ||
        !/^[A-Za-z0-9_-]{16}$/.test(parts[1]) ||
        !/^[A-Za-z0-9_-]{22}$/.test(parts[2]) ||
        !/^[A-Za-z0-9_-]+$/.test(parts[3])) {
      throw Object.assign(new Error("OAuth context envelope is malformed."), { code: "OAUTH_CONTEXT_ENVELOPE_INVALID" });
    }
    try {
      const iv = Buffer.from(parts[1], "base64url");
      const tag = Buffer.from(parts[2], "base64url");
      const ciphertext = Buffer.from(parts[3], "base64url");
      if (iv.length !== 12 || tag.length !== 16 || !ciphertext.length || ciphertext.length > MAX_PLAINTEXT_BYTES) {
        throw new Error("invalid envelope fields");
      }
      const decipher = crypto.createDecipheriv("aes-256-gcm", secret, iv, { authTagLength: 16 });
      decipher.setAAD(Buffer.from(`nkwasibwe-irhcf:oauth-context:${VERSION}`, "utf8"));
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      if (plaintext.length > MAX_PLAINTEXT_BYTES) throw new Error("plaintext too large");
      const value = JSON.parse(plaintext.toString("utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("payload must be an object");
      return value;
    } catch {
      throw Object.assign(new Error("OAuth context authentication failed."), { code: "OAUTH_CONTEXT_AUTH_FAILED" });
    }
  }

  return Object.freeze({ encryptPayload, decryptPayload });
}

module.exports = { createOAuthContextCipher, KEY_ENV, decodeKey };
