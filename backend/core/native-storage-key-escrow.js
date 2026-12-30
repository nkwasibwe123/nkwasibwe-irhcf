"use strict";

const crypto = require("node:crypto");
const { parseKey } = require("./native-storage-encryption");

const FORMAT = "NKWASIBWE_IRHCF_KEY_ESCROW";
const VERSION = 1;
const MAX_ENVELOPE_BYTES = 64 * 1024;
const AAD = Buffer.from("NKWASIBWE-IRHCF-OFFLINE-KEY-ESCROW-v1", "utf8");
const SCRYPT = Object.freeze({ N: 32768, r: 8, p: 1, keyLength: 32, maxmem: 64 * 1024 * 1024 });

function escrowError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function validatePassphrase(value) {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") < 16 || Buffer.byteLength(value, "utf8") > 1024) {
    throw escrowError("Key escrow requires a passphrase between 16 and 1024 UTF-8 bytes.", "N_STORAGE_ESCROW_PASSPHRASE_INVALID");
  }
  return value;
}

function createNativeStorageKeyEscrow() {
  function exportKeyring({ keyProvider, keyIds, passphrase } = {}) {
    const secret = validatePassphrase(passphrase);
    if (typeof keyProvider !== "function" || !Array.isArray(keyIds) || keyIds.length < 1 || keyIds.length > 100) {
      throw escrowError("Explicit key provider and 1–100 key IDs are required.", "N_STORAGE_ESCROW_INPUT_INVALID");
    }
    const keyring = Object.create(null);
    for (const idValue of [...new Set(keyIds.map(value => String(value || "")))].sort()) {
      if (!/^[a-zA-Z0-9_-]{1,40}$/.test(idValue)) {
        throw escrowError("Key escrow contains an invalid key ID.", "N_STORAGE_ESCROW_INPUT_INVALID");
      }
      const keyBytes = parseKey(keyProvider(idValue));
      try {
        keyring[idValue] = keyBytes.toString("base64url");
      } finally {
        keyBytes.fill(0);
      }
    }
    const salt = crypto.randomBytes(16);
    const nonce = crypto.randomBytes(12);
    const derived = crypto.scryptSync(secret, salt, SCRYPT.keyLength, {
      N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: SCRYPT.maxmem
    });
    const plaintext = Buffer.from(JSON.stringify({ format: FORMAT, version: VERSION, keyring }), "utf8");
    try {
      const cipher = crypto.createCipheriv("aes-256-gcm", derived, nonce);
      cipher.setAAD(AAD);
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      return Buffer.from(JSON.stringify({
        format: FORMAT,
        version: VERSION,
        kdf: "scrypt",
        scrypt: { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p },
        cipher: "aes-256-gcm",
        salt: salt.toString("base64"),
        nonce: nonce.toString("base64"),
        tag: cipher.getAuthTag().toString("base64"),
        ciphertext: ciphertext.toString("base64")
      }), "utf8");
    } finally {
      derived.fill(0);
      plaintext.fill(0);
    }
  }

  function importKeyring({ envelope, passphrase } = {}) {
    const secret = validatePassphrase(passphrase);
    // Accept only the two documented representations. Check string byte
    // length before allocating a Buffer so hostile oversized input cannot
    // force an avoidable second large allocation.
    if (typeof envelope !== "string" && !Buffer.isBuffer(envelope)) {
      throw escrowError("Key escrow envelope size is invalid.", "N_STORAGE_ESCROW_INVALID");
    }
    if (typeof envelope === "string" && Buffer.byteLength(envelope, "utf8") > MAX_ENVELOPE_BYTES) {
      throw escrowError("Key escrow envelope size is invalid.", "N_STORAGE_ESCROW_INVALID");
    }
    if (Buffer.isBuffer(envelope) && envelope.length > MAX_ENVELOPE_BYTES) {
      throw escrowError("Key escrow envelope size is invalid.", "N_STORAGE_ESCROW_INVALID");
    }
    const encodedEnvelope = Buffer.isBuffer(envelope) ? envelope : Buffer.from(envelope, "utf8");
    if (!encodedEnvelope.length) {
      throw escrowError("Key escrow envelope size is invalid.", "N_STORAGE_ESCROW_INVALID");
    }
    let value;
    try { value = JSON.parse(encodedEnvelope.toString("utf8")); }
    catch { throw escrowError("Key escrow envelope is invalid.", "N_STORAGE_ESCROW_INVALID"); }
    if (!value || value.format !== FORMAT || value.version !== VERSION ||
        value.kdf !== "scrypt" || value.cipher !== "aes-256-gcm" ||
        value.scrypt?.N !== SCRYPT.N || value.scrypt?.r !== SCRYPT.r || value.scrypt?.p !== SCRYPT.p ||
        typeof value.salt !== "string" || typeof value.nonce !== "string" ||
        typeof value.tag !== "string" || typeof value.ciphertext !== "string") {
      throw escrowError("Key escrow envelope has an unsupported format or parameters.", "N_STORAGE_ESCROW_INVALID");
    }
    const salt = Buffer.from(value.salt, "base64");
    const nonce = Buffer.from(value.nonce, "base64");
    const tag = Buffer.from(value.tag, "base64");
    const ciphertext = Buffer.from(value.ciphertext, "base64");
    if (salt.length !== 16 || nonce.length !== 12 || tag.length !== 16 ||
        !ciphertext.length || salt.toString("base64") !== value.salt ||
        nonce.toString("base64") !== value.nonce || tag.toString("base64") !== value.tag ||
        ciphertext.toString("base64") !== value.ciphertext) {
      throw escrowError("Key escrow envelope encoding is invalid.", "N_STORAGE_ESCROW_INVALID");
    }
    const derived = crypto.scryptSync(secret, salt, SCRYPT.keyLength, {
      N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: SCRYPT.maxmem
    });
    let plaintext;
    try {
      try {
        const decipher = crypto.createDecipheriv("aes-256-gcm", derived, nonce);
        decipher.setAAD(AAD);
        decipher.setAuthTag(tag);
        plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      } catch {
        throw escrowError("Key escrow authentication failed; passphrase or envelope is incorrect.", "N_STORAGE_ESCROW_AUTH_FAILED");
      }
    } finally {
      derived.fill(0);
    }
    try {
      let payload;
      try { payload = JSON.parse(plaintext.toString("utf8")); }
      catch { throw escrowError("Key escrow payload is invalid.", "N_STORAGE_ESCROW_INVALID"); }
      if (!payload || payload.format !== FORMAT || payload.version !== VERSION ||
          !payload.keyring || typeof payload.keyring !== "object" || Array.isArray(payload.keyring)) {
        throw escrowError("Key escrow payload is invalid.", "N_STORAGE_ESCROW_INVALID");
      }
      const keyring = Object.create(null);
      const entries = Object.entries(payload.keyring);
      if (entries.length < 1 || entries.length > 100) {
        throw escrowError("Key escrow key count is invalid.", "N_STORAGE_ESCROW_INVALID");
      }
      for (const [id, encoded] of entries) {
        if (!/^[a-zA-Z0-9_-]{1,40}$/.test(id)) {
          throw escrowError("Key escrow contains an invalid key ID.", "N_STORAGE_ESCROW_INVALID");
        }
        const keyBytes = parseKey(encoded);
        try {
          keyring[id] = keyBytes.toString("base64url");
        } finally {
          keyBytes.fill(0);
        }
      }
      return Object.freeze({ keyIds: Object.freeze(Object.keys(keyring).sort()), keyring: Object.freeze(keyring) });
    } finally {
      plaintext.fill(0);
    }
  }

  return Object.freeze({ exportKeyring, importKeyring });
}

module.exports = { createNativeStorageKeyEscrow, SCRYPT, MAX_ENVELOPE_BYTES };
