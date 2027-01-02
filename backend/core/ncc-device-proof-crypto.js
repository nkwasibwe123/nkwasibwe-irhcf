"use strict";

const crypto = require("node:crypto");

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

function requestBodyHash(rawBody = Buffer.alloc(0)) {
  if (!Buffer.isBuffer(rawBody) && !(rawBody instanceof Uint8Array)) {
    throw new TypeError("NCC request signing requires the exact raw request-body bytes.");
  }
  return crypto.createHash("sha256").update(rawBody).digest("hex");
}

function canonicalRequest({ method, path, timestamp, nonce, bodyHash } = {}) {
  if (typeof method !== "string" || !/^[A-Z]+$/.test(method)) {
    throw new TypeError("NCC signed request method must be uppercase ASCII letters.");
  }
  if (typeof path !== "string" || !path.startsWith("/") || path.includes("#") || /[\r\n]/.test(path)) {
    throw new TypeError("NCC signed request target must be an exact path and query without a fragment.");
  }
  if (typeof timestamp !== "string" || !/^\d{13}$/.test(timestamp)) {
    throw new TypeError("NCC signed request timestamp must be a 13-digit Unix millisecond string.");
  }
  if (typeof nonce !== "string" || !NONCE_PATTERN.test(nonce)) {
    throw new TypeError("NCC signed request nonce is malformed.");
  }
  if (typeof bodyHash !== "string" || !SHA256_HEX_PATTERN.test(bodyHash)) {
    throw new TypeError("NCC signed request body hash must be lowercase SHA-256 hex.");
  }
  return [method, path, timestamp, nonce, bodyHash].join("\n");
}

function isPublicP256Jwk(jwk) {
  return Boolean(
    jwk && typeof jwk === "object" && !Array.isArray(jwk) &&
    jwk.kty === "EC" && jwk.crv === "P-256" &&
    typeof jwk.x === "string" && /^[A-Za-z0-9_-]{43}$/.test(jwk.x) &&
    typeof jwk.y === "string" && /^[A-Za-z0-9_-]{43}$/.test(jwk.y) &&
    !Object.prototype.hasOwnProperty.call(jwk, "d")
  );
}

function verifyDeviceRequestSignature({
  publicKeyJwk, method, path, timestamp, nonce, bodyHash, signature, now = Date.now()
} = {}) {
  if (!Number.isSafeInteger(now) || typeof timestamp !== "string" || !/^\d{13}$/.test(timestamp)) return false;
  const signedAt = Number(timestamp);
  if (!Number.isSafeInteger(signedAt) || Math.abs(now - signedAt) > MAX_CLOCK_SKEW_MS) return false;
  if (!isPublicP256Jwk(publicKeyJwk)) return false;
  if (typeof signature !== "string" || signature.length !== 86 || !BASE64URL_PATTERN.test(signature)) return false;

  let signatureBytes;
  try {
    signatureBytes = Buffer.from(signature, "base64url");
    if (signatureBytes.length !== 64 || signatureBytes.toString("base64url") !== signature) return false;
    const message = canonicalRequest({ method, path, timestamp, nonce, bodyHash });
    const publicKey = crypto.createPublicKey({ key: publicKeyJwk, format: "jwk" });
    return crypto.verify("sha256", Buffer.from(message, "utf8"),
      { key: publicKey, dsaEncoding: "ieee-p1363" }, signatureBytes);
  } catch {
    return false;
  }
}

module.exports = {
  MAX_CLOCK_SKEW_MS,
  canonicalRequest,
  requestBodyHash,
  verifyDeviceRequestSignature,
  isPublicP256Jwk
};
