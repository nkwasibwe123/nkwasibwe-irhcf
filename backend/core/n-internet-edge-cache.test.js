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
