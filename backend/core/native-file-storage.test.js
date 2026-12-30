"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createNativeFileStorage } = require("./native-file-storage");

async function fixture(options = {}) {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-native-storage-"));
  return {
    rootDir,
    storage: createNativeFileStorage({ rootDir, ...options }),
    cleanup: () => fs.rm(rootDir, { recursive: true, force: true })
  };
}

test("native storage requires an explicit absolute root and valid limits", async () => {
  assert.throws(() => createNativeFileStorage({ rootDir: "" }), { code: "N_STORAGE_ROOT_REQUIRED" });
  assert.throws(() => createNativeFileStorage({ rootDir: "relative/path" }), { code: "N_STORAGE_ROOT_REQUIRED" });
  assert.throws(() => createNativeFileStorage({ rootDir: "/tmp/irhcf", maxFileBytes: 0 }), { code: "N_STORAGE_LIMIT_INVALID" });
});

test("stores, lists, exports and verifies user-owned file content", async t => {
  const f = await fixture();
  t.after(f.cleanup);
  const data = Buffer.from("native storage test");
  const saved = await f.storage.put("user_1", { name: "../../hello.txt", contentType: "text/plain", data });
  assert.equal(saved.name, "hello.txt");
  assert.equal(saved.sha256.length, 64);
  assert.equal((await f.storage.list("user_1")).length, 1);
  const fetched = await f.storage.get("user_1", saved.id);
  assert.deepEqual(fetched.data, data);
  assert.equal(fetched.metadata.userId, "user_1");
  assert.equal((await f.storage.usage("user_1")).usedBytes, data.length);
});

test("user namespaces prevent cross-user reads and deletes", async t => {
  const f = await fixture();
  t.after(f.cleanup);
  const saved = await f.storage.put("alice", { data: Buffer.from("secret") });
  assert.equal(await f.storage.get("bob", saved.id), null);
  assert.equal(await f.storage.remove("bob", saved.id), false);
  assert.equal((await f.storage.list("bob")).length, 0);
});

test("enforces per-file, aggregate byte and file-count quotas", async t => {
  const f = await fixture({ maxFileBytes: 4, userQuotaBytes: 6, maxFilesPerUser: 2 });
  t.after(f.cleanup);
  await assert.rejects(f.storage.put("alice", { data: Buffer.from("12345") }), { code: "N_STORAGE_FILE_TOO_LARGE" });
  await f.storage.put("alice", { data: Buffer.from("1234") });
  await f.storage.put("alice", { data: Buffer.from("12") });
  await assert.rejects(f.storage.put("alice", { data: Buffer.from("1") }), { code: "N_STORAGE_FILE_QUOTA" });
  assert.equal((await f.storage.usage("alice")).usedBytes, 6);
});

test("rejects unsafe user identifiers and malformed object IDs", async t => {
  const f = await fixture();
  t.after(f.cleanup);
  await assert.rejects(f.storage.put("../other-user", { data: Buffer.from("x") }), { code: "N_STORAGE_USER_INVALID" });
  await assert.rejects(f.storage.get("alice", "../escape"), { code: "N_STORAGE_ID_INVALID" });
});

test("detects tampering before returning an exported object", async t => {
  const f = await fixture();
  t.after(f.cleanup);
  const saved = await f.storage.put("alice", { data: Buffer.from("original") });
  await fs.writeFile(path.join(f.rootDir, "alice", saved.id + ".blob"), "tampered");
  await assert.rejects(f.storage.get("alice", saved.id), { code: "N_STORAGE_INTEGRITY_FAILED" });
});

test("deletes an object and updates quota usage", async t => {
  const f = await fixture();
  t.after(f.cleanup);
  const saved = await f.storage.put("alice", { data: Buffer.from("delete me") });
  assert.equal(await f.storage.remove("alice", saved.id), true);
  assert.equal(await f.storage.get("alice", saved.id), null);
  assert.deepEqual(await f.storage.usage("alice"), {
    fileCount: 0, usedBytes: 0, maxFileBytes: 10 * 1024 * 1024,
    quotaBytes: 100 * 1024 * 1024, maxFilesPerUser: 1000
  });
});


test("physical storage generations are immutable and cannot overwrite existing content", async t => {
  const f = await fixture();
  t.after(f.cleanup);
  const generation = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const logicalId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const first = await f.storage.put("alice", {
    id: generation, objectId: logicalId, data: Buffer.from("first payload")
  });
  await assert.rejects(
    f.storage.put("alice", { id: generation, objectId: logicalId, data: Buffer.from("replacement") }),
    { code: "N_STORAGE_GENERATION_EXISTS" }
  );
  const restored = await f.storage.get("alice", generation);
  assert.deepEqual(restored.data, Buffer.from("first payload"));
  assert.equal(restored.metadata.objectId, logicalId);
  assert.equal(first.id, generation);
});

test("serializes same-process writes so user quota is not exceeded concurrently", async t => {
  const f = await fixture({ maxFileBytes: 10, userQuotaBytes: 10, maxFilesPerUser: 10 });
  t.after(f.cleanup);
  const results = await Promise.allSettled([
    f.storage.put("alice", { data: Buffer.from("123456") }),
    f.storage.put("alice", { data: Buffer.from("abcdef") })
  ]);
  assert.equal(results.filter(item => item.status === "fulfilled").length, 1);
  assert.equal((await f.storage.usage("alice")).usedBytes, 6);
});
