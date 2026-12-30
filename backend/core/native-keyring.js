"use strict";

const crypto = require("node:crypto");

const ROOT_ENV = "IRHCF_CREDENTIALS_KEY";
const KEY_VERSION = 1;
const DEFAULT_KEY_BYTES = 32;
const PURPOSES = Object.freeze([
  "credentials",
  "oauth-context",
  "jwt-signing",
  "device-binding",
  "data-encryption",
  "service-auth",
  "audit-integrity"
]);

function normalizeSecret(secret) {
  if (typeof secret !== "string" || !secret.trim()) {
    const error = new Error(`${ROOT_ENV} is not configured.`);
    error.code = "NATIVE_KEYRING_ROOT_MISSING";
    throw error;
  }
  const value = Buffer.from(secret, "utf8");
  if (value.length < 32) {
    const error = new Error(`${ROOT_ENV} must contain at least 32 UTF-8 bytes.`);
    error.code = "NATIVE_KEYRING_ROOT_WEAK";
    throw error;
  }
  return value;
}

function createNativeKeyring({ rootSecret = process.env[ROOT_ENV], version = KEY_VERSION } = {}) {
  const rootKey = normalizeSecret(rootSecret);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new TypeError("Key version must be a positive safe integer.");
  }

  function deriveKey(purpose, { bytes = DEFAULT_KEY_BYTES } = {}) {
    if (!PURPOSES.includes(purpose)) {
      const error = new Error("Unsupported native key purpose.");
      error.code = "NATIVE_KEY_PURPOSE_UNSUPPORTED";
      throw error;
    }
    if (!Number.isSafeInteger(bytes) || bytes < 16 || bytes > 64) {
      throw new RangeError("Derived key length must be between 16 and 64 bytes.");
    }
    const info = Buffer.from(`NKWASIBWE-IRHCF\\0v${version}\\0${purpose}`, "utf8");
    return Buffer.from(crypto.hkdfSync("sha256", rootKey, Buffer.from("NKWASIBWE-IRHCF-NATIVE-KEYRING"), info, bytes));
  }

  function fingerprint(purpose) {
    return crypto.createHash("sha256").update(deriveKey(purpose)).digest("hex").slice(0, 16);
  }

  function describe() {
    return {
      engine: "node-crypto-hkdf-sha256",
      keyVersion: version,
      purposes: [...PURPOSES],
      rootConfigured: true,
      rootSecretExposed: false
    };
  }

  return Object.freeze({ deriveKey, fingerprint, describe });
}

function generateRootSecret() {
  return crypto.randomBytes(32).toString("base64url");
}

module.exports = {
  createNativeKeyring,
  generateRootSecret,
  KEY_VERSION,
  PURPOSES
};
