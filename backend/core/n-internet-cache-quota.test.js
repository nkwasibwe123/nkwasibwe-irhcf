"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { planNInternetCacheEviction } = require("./n-internet-cache-quota");

const hash = (n) => n.toString(16).padStart(64, "0");
const entry = (n, fields = {}) => ({ sha256: hash(n), sizeBytes: 100, lastAccessedAt: n * 100, expiresAt: 5000, ...fields });

test("no eviction occurs within quota", () => {
  const result = planNInternetCacheEviction({ maxBytes: 500, currentBytes: 400, entries: [entry(1)], now: 1000 });
  assert.equal(result.withinQuota, true);
  assert.equal(result.evict.length, 0);
});
test("expired objects are selected before LRU objects", () => {
  const result = planNInternetCacheEviction({ maxBytes: 100, currentBytes: 300, now: 1000, entries: [
    entry(1, { expiresAt: 900, lastAccessedAt: 900 }),
    entry(2, { expiresAt: 5000, lastAccessedAt: 100 }),
    entry(3, { expiresAt: 5000, lastAccessedAt: 200 })
  ] });
  assert.deepEqual(result.evict.map((x) => x.sha256), [hash(1), hash(2)]);
  assert.equal(result.withinQuota, true);
});
test("pinned, in-use, and explicitly protected entries are never selected", () => {
  const result = planNInternetCacheEviction({ maxBytes: 0, currentBytes: 300, now: 1000, protectedHashes: [hash(3)], entries: [
    entry(1, { pinned: true }), entry(2, { inUse: true }), entry(3), entry(4)
  ] });
  assert.deepEqual(result.evict.map((x) => x.sha256), [hash(4)]);
  assert.equal(result.withinQuota, false);
});
test("deterministic tie breaking uses hash", () => {
  const result = planNInternetCacheEviction({ maxBytes: 100, currentBytes: 200, now: 1000, entries: [entry(2), entry(1)] });
  assert.equal(result.evict[0].sha256, hash(1));
});
test("invalid hashes, duplicate entries, and invalid sizes are rejected", () => {
  assert.throws(() => planNInternetCacheEviction({ maxBytes: 1, currentBytes: 2, entries: [{ sha256: "../x", sizeBytes: 1, lastAccessedAt: 1, expiresAt: 2 }] }), TypeError);
  assert.throws(() => planNInternetCacheEviction({ maxBytes: 1, currentBytes: 2, entries: [entry(1), entry(1)] }), TypeError);
  assert.throws(() => planNInternetCacheEviction({ maxBytes: -1, currentBytes: 2, entries: [] }), RangeError);
});
test("reports quota as unreclaimable when protected bytes exceed capacity", () => {
  const result = planNInternetCacheEviction({ maxBytes: 0, currentBytes: 100, entries: [entry(1, { pinned: true })], now: 1000 });
  assert.equal(result.withinQuota, false);
  assert.equal(result.unreclaimableBytes, 100);
});
