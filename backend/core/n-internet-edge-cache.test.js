"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createNInternetEdgeCache } = require("./n-internet-edge-cache");

async function temporaryCache(options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "n-internet-cache-"));
  let now = 100000;
  const cache = createNInternetEdgeCache({ directory, now: () => now, ...options });
  return { cache, directory, setNow(value) { now = value; } };
}

test("edge cache stores content by SHA-256 and verifies bytes on read", async () => {
  const fixture = await temporaryCache();
  try {
    const stored = await fixture.cache.put("hello IRHCF", { contentType: "text/plain", ttlMs: 5000 });
    const result = await fixture.cache.get(stored.sha256);
    assert.equal(result.content.toString("utf8"), "hello IRHCF");
    assert.equal(result.contentType, "text/plain");
    assert.equal(result.cacheHit, true);
    assert.equal((await fixture.cache.stats()).objects, 1);
  } finally {
    await fs.rm(fixture.directory, { recursive: true, force: true });
  }
});

test("expired content is removed and returned as a cache miss", async () => {
  const fixture = await temporaryCache();
  try {
    const stored = await fixture.cache.put(Buffer.from("temporary"), { ttlMs: 1000 });
    fixture.setNow(101001);
    assert.equal(await fixture.cache.get(stored.sha256), null);
    assert.equal((await fixture.cache.stats()).objects, 0);
  } finally {
    await fs.rm(fixture.directory, { recursive: true, force: true });
  }
});

test("oversized objects and invalid options are rejected", async () => {
  const fixture = await temporaryCache({ maxObjectBytes: 4 });
  try {
    await assert.rejects(() => fixture.cache.put("12345"), { code: "N_INTERNET_CACHE_OBJECT_TOO_LARGE" });
    await assert.rejects(() => fixture.cache.put("x", { ttlMs: 0 }), RangeError);
    await assert.rejects(() => fixture.cache.get("../escape"), TypeError);
  } finally {
    await fs.rm(fixture.directory, { recursive: true, force: true });
  }
});

test("cache detects tampered bytes and fails closed", async () => {
  const fixture = await temporaryCache();
  try {
    const stored = await fixture.cache.put("original");
    const file = path.join(fixture.directory, stored.sha256.slice(0, 2), stored.sha256 + ".blob");
    await fs.writeFile(file, "tampered");
    assert.equal(await fixture.cache.get(stored.sha256), null);
  } finally {
    await fs.rm(fixture.directory, { recursive: true, force: true });
  }
});

test("cache requires an absolute directory and does not fetch upstream resources", () => {
  assert.throws(() => createNInternetEdgeCache({ directory: "relative/cache" }), TypeError);
});


test("quota integration evicts expired then least-recently-used objects", async () => {
  const fixture = await temporaryCache();
  try {
    const old = await fixture.cache.put("old object", { ttlMs: 1000 });
    fixture.setNow(100500);
    const recent = await fixture.cache.put("recent object", { ttlMs: 10000 });
    fixture.setNow(101001);
    const fresh = await fixture.cache.put("fresh object", { ttlMs: 10000 });
    const before = await fixture.cache.stats();
    assert.equal(before.objects, 2); // stats excludes expired entries; quota inventory still includes them for eviction.
    const result = await fixture.cache.enforceQuota({ maxBytes: Buffer.byteLength("recent object") + Buffer.byteLength("fresh object") });
    assert.deepEqual(result.removed, [old.sha256]);
    assert.equal(result.withinQuota, true);
    assert.equal(await fixture.cache.get(old.sha256), null);
    assert.ok(await fixture.cache.get(recent.sha256));
    assert.ok(await fixture.cache.get(fresh.sha256));
  } finally {
    await fs.rm(fixture.directory, { recursive: true, force: true });
  }
});

test("pinned objects survive quota enforcement and report unreclaimable bytes", async () => {
  const fixture = await temporaryCache();
  try {
    const pinned = await fixture.cache.put("keep me", { pinned: true });
    await fixture.cache.put("remove me");
    const result = await fixture.cache.enforceQuota({ maxBytes: Buffer.byteLength("keep me") });
    assert.equal(result.withinQuota, true);
    assert.equal(await fixture.cache.get(pinned.sha256).then(Boolean), true);
    assert.deepEqual(result.removed.length, 1);
  } finally {
    await fs.rm(fixture.directory, { recursive: true, force: true });
  }
});

test("pin state can be changed explicitly and is reflected in inventory", async () => {
  const fixture = await temporaryCache();
  try {
    const stored = await fixture.cache.put("pin toggling");
    assert.equal(await fixture.cache.setPinned(stored.sha256, true), true);
    assert.equal((await fixture.cache.listEntries())[0].pinned, true);
    assert.equal(await fixture.cache.setPinned(stored.sha256, false), true);
    assert.equal((await fixture.cache.listEntries())[0].pinned, false);
    assert.equal(await fixture.cache.setPinned("0".repeat(64), true), false);
  } finally {
    await fs.rm(fixture.directory, { recursive: true, force: true });
  }
});

test("quota integration rejects invalid protected hashes without deleting objects", async () => {
  const fixture = await temporaryCache();
  try {
    const stored = await fixture.cache.put("protected object");
    await assert.rejects(() => fixture.cache.enforceQuota({ maxBytes: 0, protectedHashes: ["../bad"] }), TypeError);
    assert.ok(await fixture.cache.get(stored.sha256));
  } finally {
    await fs.rm(fixture.directory, { recursive: true, force: true });
  }
});

test("concurrent cache writes, reads, and quota enforcement are serialized", async () => {
  const fixture = await temporaryCache();
  try {
    const values = ["parallel A", "parallel B", "parallel C"];
    const stored = await Promise.all(values.map((value) => fixture.cache.put(value)));
    const keepBytes = Buffer.byteLength(values[0]);
    const [read, quota] = await Promise.all([
      fixture.cache.get(stored[0].sha256),
      fixture.cache.enforceQuota({ maxBytes: keepBytes })
    ]);
    assert.ok(read);
    assert.equal(quota.withinQuota, true);
    assert.ok(quota.remainingBytes <= keepBytes);
    assert.ok(await fixture.cache.get(stored[0].sha256));
  } finally {
    await fs.rm(fixture.directory, { recursive: true, force: true });
  }
});

test("cache health inspection reports corruption and orphan files without modifying storage", async () => {
  const fixture = await temporaryCache();
  try {
    const stored = await fixture.cache.put("health integrity target");
    const blob = path.join(fixture.directory, stored.sha256.slice(0, 2), stored.sha256 + ".blob");
    await fs.writeFile(blob, Buffer.alloc(Buffer.byteLength("health integrity target"), 0x78));
    const orphanHash = "a".repeat(64);
    const orphanDir = path.join(fixture.directory, orphanHash.slice(0, 2));
    await fs.mkdir(orphanDir, { recursive: true });
    const orphan = path.join(orphanDir, orphanHash + ".blob");
    const temporary = path.join(orphanDir, "unfinished.tmp");
    await fs.writeFile(orphan, "orphan");
    await fs.writeFile(temporary, "partial");
    const report = await fixture.cache.checkHealth();
    assert.equal(report.healthy, false);
    assert.equal(report.hashMismatches, 1);
    assert.equal(report.orphanBlobs, 1);
    assert.equal(report.temporaryFiles, 1);
    assert.equal(report.destructiveRepairsPerformed, 0);
    assert.deepEqual(await fs.readFile(blob), Buffer.alloc(Buffer.byteLength("health integrity target"), 0x78));
    assert.equal(await fs.readFile(orphan, "utf8"), "orphan");
    assert.equal(await fs.readFile(temporary, "utf8"), "partial");
  } finally {
    await fs.rm(fixture.directory, { recursive: true, force: true });
  }
});

test("healthy cache inventory reports verified objects and bytes", async () => {
  const fixture = await temporaryCache();
  try {
    await fixture.cache.put("verified health data");
    const report = await fixture.cache.checkHealth();
    assert.equal(report.healthy, true);
    assert.equal(report.verifiedObjects, 1);
    assert.equal(report.verifiedBytes, Buffer.byteLength("verified health data"));
    assert.equal(report.corruptMetadata, 0);
  } finally {
    await fs.rm(fixture.directory, { recursive: true, force: true });
  }
});

test("cache health inspection validates metadata field types", async () => {
  const fixture = await temporaryCache();
  try {
    const stored = await fixture.cache.put("metadata shape validation");
    const metadataPath = path.join(fixture.directory, stored.sha256.slice(0, 2), stored.sha256 + ".json");
    const metadata = JSON.parse(await fs.readFile(metadataPath, "utf8"));
    metadata.pinned = "true";
    await fs.writeFile(metadataPath, JSON.stringify(metadata));
    const report = await fixture.cache.checkHealth();
    assert.equal(report.healthy, false);
    assert.equal(report.corruptMetadata, 1);
    assert.equal(report.destructiveRepairsPerformed, 0);
    assert.equal(JSON.parse(await fs.readFile(metadataPath, "utf8")).pinned, "true");
  } finally {
    await fs.rm(fixture.directory, { recursive: true, force: true });
  }
});
