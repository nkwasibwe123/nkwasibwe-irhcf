"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeOAuthContextCipher } = require("./native-oauth-context-cipher");

function makeKeyring() {
  return {
    deriveKey(purpose, options) {
      assert.equal(purpose, "oauth-context");
      assert.deepEqual(options, { bytes: 32 });
      return Buffer.alloc(32, 0x5a);
    }
  };
}

test("encrypts and decrypts OAuth context with authenticated AES-256-GCM", () => {
  const cipher = createNativeOAuthContextCipher({ keyring: makeKeyring() });
  const context = { nonce: "nonce-value", codeVerifier: "pkce-value", redirectUri: "https://example.test/callback" };
  const encrypted = cipher.encryptPayload(context);
  assert.match(encrypted, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.notEqual(encrypted.includes("pkce-value"), true);
  assert.deepEqual(cipher.decryptPayload(encrypted), context);
});

test("uses a fresh nonce for each encryption", () => {
  const cipher = createNativeOAuthContextCipher({ keyring: makeKeyring() });
  const a = cipher.encryptPayload({ value: "same" });
  const b = cipher.encryptPayload({ value: "same" });
  assert.notEqual(a, b);
});

test("rejects modified ciphertext and authentication tags", () => {
  const cipher = createNativeOAuthContextCipher({ keyring: makeKeyring() });
  const encrypted = cipher.encryptPayload({ secret: "private" });
  const parts = encrypted.split(".");
  parts[3] = (parts[3][0] === "A" ? "B" : "A") + parts[3].slice(1);
  assert.throws(() => cipher.decryptPayload(parts.join(".")));
});

test("rejects unsupported versions, malformed input, and non-object payloads", () => {
  const cipher = createNativeOAuthContextCipher({ keyring: makeKeyring() });
  assert.throws(() => cipher.decryptPayload("v2.abc.def.ghi"));
  assert.throws(() => cipher.decryptPayload("not-an-envelope"));
  assert.throws(() => cipher.encryptPayload("string"));
  assert.throws(() => cipher.encryptPayload([]));
  assert.throws(() => cipher.encryptPayload(new Date()));
});

test("requires a native keyring and a 32-byte derived key", () => {
  assert.throws(() => createNativeOAuthContextCipher(), TypeError);
  assert.throws(() => createNativeOAuthContextCipher({
    keyring: { deriveKey: () => Buffer.alloc(16) }
  }), TypeError);
});
