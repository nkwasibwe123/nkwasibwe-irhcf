"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createNativeStorageEncryption } = require("./native-storage-encryption");

const key = crypto.randomBytes(32);

test("requires an explicit 256-bit key provider", () => {
  assert.throws(() => createNativeStorageEncryption(), { code: "N_STORAGE_KEY_PROVIDER_REQUIRED" });
  const invalid = createNativeStorageEncryption({ keyProvider: () => "weak" });
  assert.throws(() => invalid.encrypt(Buffer.from("x"), {
    userId: "test-user",
    objectId: "8c2a35c7-3a7a-4c42-8a44-59b2edc8330f"
  }), { code: "N_STORAGE_KEY_INVALID" });
});

test("encrypts and decrypts content using authenticated AES-256-GCM", () => {
  const encryption = createNativeStorageEncryption({ keyProvider: () => key });
  const original = Buffer.from("private file content");
  const context = { userId: "user_42", objectId: "8c2a35c7-3a7a-4c42-8a44-59b2edc8330f" };
  const encrypted = encryption.encrypt(original, context);
  assert.notDeepEqual(encrypted, original);
  assert.deepEqual(encryption.decrypt(encrypted, context), original);
});

test("rejects tampered envelopes and wrong user/object context", () => {
  const encryption = createNativeStorageEncryption({ keyProvider: () => key });
  const context = { userId: "alice", objectId: "8c2a35c7-3a7a-4c42-8a44-59b2edc8330f" };
  const encrypted = encryption.encrypt(Buffer.from("secret"), context);
  const tampered = Buffer.from(encrypted);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => encryption.decrypt(tampered, context), { code: "N_STORAGE_DECRYPT_FAILED" });
  assert.throws(() => encryption.decrypt(encrypted, { ...context, userId: "bob" }), { code: "N_STORAGE_DECRYPT_FAILED" });
  assert.throws(() => encryption.decrypt(encrypted, { ...context, objectId: "8c2a35c7-3a7a-4c42-8a44-59b2edc83310" }), { code: "N_STORAGE_DECRYPT_FAILED" });
});

test("supports key rotation by resolving the key identifier stored in each envelope", () => {
  const keys = { old: crypto.randomBytes(32), current: crypto.randomBytes(32) };
  const oldAdapter = createNativeStorageEncryption({ keyId: "old", keyProvider: id => keys[id] });
  const currentAdapter = createNativeStorageEncryption({ keyId: "current", keyProvider: id => keys[id] });
  const context = { userId: "alice", objectId: "8c2a35c7-3a7a-4c42-8a44-59b2edc8330f" };
  const oldEnvelope = oldAdapter.encrypt(Buffer.from("rotatable"), context);
  assert.deepEqual(currentAdapter.decrypt(oldEnvelope, context), Buffer.from("rotatable"));
  const newEnvelope = currentAdapter.encrypt(Buffer.from("rotatable"), context);
  assert.deepEqual(oldAdapter.decrypt(newEnvelope, context), Buffer.from("rotatable"));
});

test("rejects unsupported envelope versions and malformed identifiers", () => {
  const encryption = createNativeStorageEncryption({ keyProvider: () => key });
  const context = { userId: "alice", objectId: "8c2a35c7-3a7a-4c42-8a44-59b2edc8330f" };
  assert.throws(() => encryption.encrypt(Buffer.from("x"), { ...context, objectId: "../escape" }), { code: "N_STORAGE_OBJECT_ID_INVALID" });
  const encrypted = encryption.encrypt(Buffer.from("x"), context);
  const invalid = Buffer.from(encrypted);
  invalid[8] = 99;
  assert.throws(() => encryption.decrypt(invalid, context), { code: "N_STORAGE_ENVELOPE_VERSION" });
});


test("offline key escrow exports and imports an encrypted keyring without plaintext key material", () => {
  const { createNativeStorageKeyEscrow } = require("./native-storage-key-escrow");
  const keys = new Map([
    ["old-v1", Buffer.alloc(32, 11)],
    ["new-v2", Buffer.alloc(32, 22)]
  ]);
  const escrow = createNativeStorageKeyEscrow();
  const passphrase = "correct horse battery staple 2026";
  const envelope = escrow.exportKeyring({
    keyProvider: id => keys.get(id),
    keyIds: ["old-v1", "new-v2"],
    passphrase
  });
  assert.equal(envelope.includes(Buffer.alloc(32, 11).toString("base64url")), false);
  assert.equal(envelope.includes(Buffer.alloc(32, 22).toString("base64url")), false);
  const restored = escrow.importKeyring({ envelope, passphrase });
  assert.deepEqual(restored.keyIds, ["new-v2", "old-v1"]);
  assert.equal(Buffer.from(restored.keyring["old-v1"], "base64url").equals(keys.get("old-v1")), true);
  assert.equal(Buffer.from(restored.keyring["new-v2"], "base64url").equals(keys.get("new-v2")), true);
});

test("offline key escrow rejects wrong passphrases and invalid key material", () => {
  const { createNativeStorageKeyEscrow } = require("./native-storage-key-escrow");
  const escrow = createNativeStorageKeyEscrow();
  const envelope = escrow.exportKeyring({
    keyProvider: () => Buffer.alloc(32, 1),
    keyIds: ["local-v1"],
    passphrase: "a sufficiently long escrow passphrase"
  });
  assert.throws(() => escrow.importKeyring({
    envelope, passphrase: "a different sufficiently long passphrase"
  }), { code: "N_STORAGE_ESCROW_AUTH_FAILED" });
  assert.throws(() => escrow.exportKeyring({
    keyProvider: () => Buffer.alloc(16),
    keyIds: ["local-v1"],
    passphrase: "a sufficiently long escrow passphrase"
  }), { code: "N_STORAGE_KEY_INVALID" });
});
