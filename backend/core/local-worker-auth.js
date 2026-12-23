"use strict";

const crypto = require("node:crypto");

const TOKEN_PREFIX = "irhcf_phone_v1_";
const TOKEN_BYTES = 32;

function createPhoneWorkerCredential() {
  const secret = crypto.randomBytes(TOKEN_BYTES).toString("base64url");
  const token = TOKEN_PREFIX + secret;
  return {
    token,
    tokenHash: hashPhoneWorkerCredential(token)
  };
}

function hashPhoneWorkerCredential(token) {
  if (typeof token !== "string" || !token.startsWith(TOKEN_PREFIX)) {
    throw new TypeError("Invalid phone worker credential.");
  }
  const secret = token.slice(TOKEN_PREFIX.length);
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(secret)) {
    throw new TypeError("Invalid phone worker credential.");
  }
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

function verifyPhoneWorkerCredential(token, expectedHash) {
  if (typeof expectedHash !== "string" || !/^[a-f0-9]{64}$/i.test(expectedHash)) {
    return false;
  }
  let actualHash;
  try {
    actualHash = hashPhoneWorkerCredential(token);
  } catch {
    return false;
  }
  const actual = Buffer.from(actualHash, "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function readBearerCredential(header) {
  if (typeof header !== "string") return null;
  const match = /^Bearer (irhcf_phone_v1_[A-Za-z0-9_-]{40,64})$/.exec(header.trim());
  return match ? match[1] : null;
}

module.exports = {
  TOKEN_PREFIX,
  createPhoneWorkerCredential,
  hashPhoneWorkerCredential,
  verifyPhoneWorkerCredential,
  readBearerCredential
};
