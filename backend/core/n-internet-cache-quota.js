"use strict";

const HASH_RE = /^[a-f0-9]{64}$/;

function nonNegativeInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(name + " must be a non-negative safe integer.");
  return value;
}

/**
 * Pure eviction planner. It never deletes files. The caller must revalidate
 * metadata and perform deletion through the cache's own safe hash API.
 */
function planNInternetCacheEviction(options = {}) {
  const maxBytes = nonNegativeInteger(options.maxBytes, "maxBytes");
  const currentBytes = nonNegativeInteger(options.currentBytes, "currentBytes");
  const entries = options.entries;
  if (!Array.isArray(entries)) throw new TypeError("entries must be an array.");
  const now = nonNegativeInteger(options.now === undefined ? Date.now() : options.now, "now");
  const protectedHashes = new Set(options.protectedHashes || []);
  for (const hash of protectedHashes) if (typeof hash !== "string" || !HASH_RE.test(hash)) {
    throw new TypeError("protectedHashes must contain SHA-256 hashes.");
  }
  const seen = new Set();
  const normalized = entries.map((entry) => {
    if (!entry || typeof entry !== "object" || typeof entry.sha256 !== "string" || !HASH_RE.test(entry.sha256)) {
      throw new TypeError("Every cache entry must have a valid SHA-256 hash.");
    }
    if (seen.has(entry.sha256)) throw new TypeError("Duplicate cache entry hash.");
    seen.add(entry.sha256);
    const sizeBytes = nonNegativeInteger(entry.sizeBytes, "entry.sizeBytes");
    const lastAccessedAt = nonNegativeInteger(entry.lastAccessedAt, "entry.lastAccessedAt");
    const expiresAt = nonNegativeInteger(entry.expiresAt, "entry.expiresAt");
    return { sha256: entry.sha256, sizeBytes, lastAccessedAt, expiresAt, pinned: entry.pinned === true, inUse: entry.inUse === true };
  });
  if (currentBytes <= maxBytes) return Object.freeze({ requiredBytes: 0, evict: Object.freeze([]), remainingBytes: currentBytes, withinQuota: true });
  const requiredBytes = currentBytes - maxBytes;
  const candidates = normalized.filter((entry) => !entry.pinned && !entry.inUse && !protectedHashes.has(entry.sha256));
  candidates.sort((a, b) => {
    const aExpired = a.expiresAt <= now ? 0 : 1;
    const bExpired = b.expiresAt <= now ? 0 : 1;
    return aExpired - bExpired || a.lastAccessedAt - b.lastAccessedAt || a.sha256.localeCompare(b.sha256);
  });
  const evict = [];
  let reclaimedBytes = 0;
  for (const entry of candidates) {
    if (reclaimedBytes >= requiredBytes) break;
    evict.push(Object.freeze({ sha256: entry.sha256, sizeBytes: entry.sizeBytes, reason: entry.expiresAt <= now ? "expired" : "least_recently_used" }));
    reclaimedBytes += entry.sizeBytes;
  }
  return Object.freeze({
    requiredBytes,
    evict: Object.freeze(evict),
    remainingBytes: Math.max(0, currentBytes - reclaimedBytes),
    withinQuota: reclaimedBytes >= requiredBytes,
    unreclaimableBytes: Math.max(0, requiredBytes - reclaimedBytes)
  });
}

module.exports = { planNInternetCacheEviction };
