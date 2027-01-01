"use strict";

const crypto = require("node:crypto");

function parseKey(input) {
  if (Buffer.isBuffer(input)) {
    if (input.length === 32) return Buffer.from(input);
    throw new Error("N-RP secret encryption key must be exactly 32 bytes.");
  }
  if (typeof input !== "string" || !input) throw new Error("N-RP secret encryption key is not configured.");
  if (/^[a-f0-9]{64}$/i.test(input)) return Buffer.from(input, "hex");
  const decoded = Buffer.from(input, "base64");
  if (decoded.length === 32 && decoded.toString("base64").replace(/=+$/, "") === input.replace(/=+$/, "")) return decoded;
  throw new Error("N-RP secret encryption key must be a 32-byte hex or base64 value.");
}

function createNativeSecretVault(keyInput) {
  let key;
  try { key = parseKey(keyInput); } catch (error) {
    const wrapped = new Error(error.message);
    wrapped.code = keyInput ? "N_RP_INVALID_SECRET_KEY" : "N_RP_SECRET_VAULT_NOT_CONFIGURED";
    throw wrapped;
  }

  function encrypt({ serviceId, name, value }) {
    if (typeof serviceId !== "string" || !serviceId || typeof name !== "string" || !name ||
        typeof value !== "string" || value.length === 0 || Buffer.byteLength(value, "utf8") > 65536) {
      throw Object.assign(new Error("Secret requires a service, name and a value of 1-65536 UTF-8 bytes."), { status: 400, code: "N_RP_INVALID_SECRET" });
    }
    const iv = crypto.randomBytes(12);
    const aad = Buffer.from(`n-rp:v1:${serviceId}:${name}`, "utf8");
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return {
      keyVersion: "v1",
      iv: iv.toString("base64"),
      ciphertext: ciphertext.toString("base64"),
      authTag: cipher.getAuthTag().toString("base64")
    };
  }

  function decrypt({ serviceId, name, encrypted }) {
    if (!encrypted || encrypted.keyVersion !== "v1") throw new Error("Unsupported N-RP secret key version.");
    const iv = Buffer.from(encrypted.iv, "base64");
    const ciphertext = Buffer.from(encrypted.ciphertext, "base64");
    const authTag = Buffer.from(encrypted.authTag, "base64");
    if (iv.length !== 12 || authTag.length !== 16) throw new Error("Encrypted N-RP secret envelope is malformed.");
    const aad = Buffer.from(`n-rp:v1:${serviceId}:${name}`, "utf8");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  }

  return Object.freeze({ encrypt, decrypt, keyVersion: "v1" });
}

module.exports = { createNativeSecretVault };
