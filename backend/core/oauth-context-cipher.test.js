"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createOAuthContextCipher, decodeKey, KEY_ENV } = require("./oauth-context-cipher");

const key = crypto.randomBytes(32).toString("base64url");

test("requires a canonical 32-byte encryption key and fails closed", () => {
  assert.throws(() => createOAuthContextCipher({ key: "" }), { code: "OAUTH_ENCRYPTION_KEY_INVALID" });
  assert.throws(() => decodeKey(Buffer.alloc(31).toString("base64url")), { code: "OAUTH_ENCRYPTION_KEY_INVALID" });
  assert.equal(KEY_ENV, "IRHCF_OAUTH_CONTEXT_ENCRYPTION_KEY");
});

test("encrypts and decrypts context using authenticated AES-256-GCM", () => {
  const cipher = createOAuthContextCipher({ key });
  const payload = { nonce: crypto.randomBytes(32).toString("base64url"), codeVerifier: crypto.randomBytes(48).toString("base64url") };
  const envelope = cipher.encryptPayload(payload);
  assert.match(envelope, /^v1\./);
  assert.equal(envelope.includes(payload.nonce), false);
  assert.equal(envelope.includes(payload.codeVerifier), false);
  assert.deepEqual(cipher.decryptPayload(envelope), payload);
});

test("uses a fresh IV for every encryption", () => {
  const cipher = createOAuthContextCipher({ key });
  assert.notEqual(cipher.encryptPayload({ value: "same" }), cipher.encryptPayload({ value: "same" }));
});

test("rejects tampered ciphertext, tag, version and malformed envelopes", () => {
  const cipher = createOAuthContextCipher({ key });
  const envelope = cipher.encryptPayload({ nonce: "sensitive" });
  const parts = envelope.split(".");
  parts[3] = (parts[3][0] === "A" ? "B" : "A") + parts[3].slice(1);
  assert.throws(() => cipher.decryptPayload(parts.join(".")), { code: "OAUTH_CONTEXT_AUTH_FAILED" });
  assert.throws(() => cipher.decryptPayload("v2.a.b.c"), { code: "OAUTH_CONTEXT_ENVELOPE_INVALID" });
  assert.throws(() => cipher.decryptPayload("not-an-envelope"), { code: "OAUTH_CONTEXT_ENVELOPE_INVALID" });
});

test("rejects oversized or non-object payloads", () => {
  const cipher = createOAuthContextCipher({ key });
  assert.throws(() => cipher.encryptPayload({ value: "x".repeat(9000) }), { code: "OAUTH_CONTEXT_SIZE_INVALID" });
});
