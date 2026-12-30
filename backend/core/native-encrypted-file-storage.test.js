"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createNativeFileStorage } = require("./native-file-storage");
const { createNativeStorageEncryption } = require("./native-storage-encryption");
const { createEncryptedNativeFileStorage } = require("./native-encrypted-file-storage");

async function fixture(t) {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-encrypted-storage-"));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const storage = createNativeFileStorage({ rootDir });
  const encryption = createNativeStorageEncryption({ keyProvider: () => crypto.randomBytes(32) });
  // Use a stable test key for both encrypt and decrypt operations.
  const stableEncryption = createNativeStorageEncryption({ keyProvider: () => Buffer.alloc(32, 7) });
  return { rootDir, storage, encryption: stableEncryption,
    encryptedStorage: createEncryptedNativeFileStorage({ storage, encryption: stableEncryption }) };
}

test("encrypted adapter stores ciphertext and returns plaintext only after authenticated decryption", async t => {
  const f = await fixture(t);
  const data = Buffer.from("private native file");
  const saved = await f.encryptedStorage.put("user_10", { name: "private.txt", contentType: "text/plain", data });
  assert.equal(saved.encrypted, true);
  assert.equal(saved.bytes, data.length);
  assert.ok(saved.storedBytes > data.length);
  const onDisk = await f.storage.get("user_10", saved.id);
  assert.notDeepEqual(onDisk.data, data);
  const restored = await f.encryptedStorage.get("user_10", saved.id);
  assert.deepEqual(restored.data, data);
  assert.equal(restored.metadata.contentType, "text/plain");
});

test("encrypted adapter keeps tenant isolation and reports logical versus stored usage", async t => {
  const f = await fixture(t);
  const saved = await f.encryptedStorage.put("alice", { data: Buffer.from("account data") });
  assert.equal(await f.encryptedStorage.get("bob", saved.id), null);
  const usage = await f.encryptedStorage.usage("alice");
  assert.equal(usage.logicalBytes, 12);
  assert.equal(usage.encryptedObjects, 1);
  assert.ok(usage.storedBytes > usage.logicalBytes);
});

test("encrypted adapter refuses to expose plaintext for legacy unencrypted objects", async t => {
  const f = await fixture(t);
  const saved = await f.storage.put("alice", { data: Buffer.from("legacy") });
  await assert.rejects(f.encryptedStorage.get("alice", saved.id), { code: "N_STORAGE_ENCRYPTION_REQUIRED" });
});


test("encrypted adapter isolates immutable physical generations while preserving logical encryption identity", async t => {
  const f = await fixture(t);
  const logicalId = crypto.randomUUID();
  const firstGeneration = crypto.randomUUID();
  const secondGeneration = crypto.randomUUID();
  const first = await f.encryptedStorage.put("alice", {
    id: logicalId, storageKey: firstGeneration, data: Buffer.from("generation one")
  });
  const second = await f.encryptedStorage.put("alice", {
    id: logicalId, storageKey: secondGeneration, data: Buffer.from("generation two")
  });
  assert.equal(first.id, logicalId);
  assert.equal(second.id, logicalId);
  assert.equal(first.storageKey, firstGeneration);
  assert.equal(second.storageKey, secondGeneration);
  assert.deepEqual((await f.encryptedStorage.get("alice", logicalId, firstGeneration)).data,
    Buffer.from("generation one"));
  assert.deepEqual((await f.encryptedStorage.get("alice", logicalId, secondGeneration)).data,
    Buffer.from("generation two"));
  const listed = await f.encryptedStorage.list("alice");
  assert.equal(listed.length, 2);
  assert.ok(listed.every(item => item.id === logicalId));
  await f.encryptedStorage.remove("alice", logicalId, firstGeneration);
  assert.equal(await f.encryptedStorage.get("alice", logicalId, firstGeneration), null);
  assert.deepEqual((await f.encryptedStorage.get("alice", logicalId, secondGeneration)).data,
    Buffer.from("generation two"));
});

test("encrypted adapter requires both storage and encryption components", () => {
  assert.throws(() => createEncryptedNativeFileStorage(), /initialized native file storage adapter/);
});
