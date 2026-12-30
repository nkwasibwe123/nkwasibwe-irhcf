"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const HASH_RE = /^[a-f0-9]{64}$/;

function toBuffer(value) {
  if (Buffer.isBuffer(value)) return Buffer.from(value);
  if (typeof value === "string") return Buffer.from(value, "utf8");
  if (value instanceof Uint8Array) return Buffer.from(value);
  throw new TypeError("Cache content must be a string, Buffer, or Uint8Array.");
}

function safeInteger(value, fallback, min, max, label) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new RangeError(label + " must be between " + min + " and " + max + ".");
  }
  return number;
}

function createNInternetEdgeCache(options = {}) {
  const root = path.resolve(String(options.directory || ""));
  if (!options.directory || !path.isAbsolute(String(options.directory))) {
    throw new TypeError("An absolute cache directory is required.");
  }
  const maxObjectBytes = safeInteger(options.maxObjectBytes, 2 * 1024 * 1024, 1, 64 * 1024 * 1024, "maxObjectBytes");
  const defaultTtlMs = safeInteger(options.defaultTtlMs, 60 * 60 * 1000, 1000, 30 * 24 * 60 * 60 * 1000, "defaultTtlMs");
  const now = options.now || Date.now;
  let initialized = false;
  let mutationTail = Promise.resolve();

  function serializeMutation(operation) {
    const next = mutationTail.then(operation, operation);
    mutationTail = next.catch(() => {});
    return next;
  }

  async function writeMetadataAtomic(metaFile, metadata) {
    const nonce = crypto.randomBytes(8).toString("hex");
    const temporary = metaFile + "." + nonce + ".tmp";
    try {
      await fs.writeFile(temporary, JSON.stringify(metadata), { flag: "wx", mode: 0o600 });
      await fs.rename(temporary, metaFile);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
  }

  function objectPath(hash, suffix) {
    if (!HASH_RE.test(hash)) throw new TypeError("A valid SHA-256 content hash is required.");
    return path.join(root, hash.slice(0, 2), hash + suffix);
  }

  async function initialize() {
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    initialized = true;
  }

  async function ensureReady() {
    if (!initialized) await initialize();
  }

  async function putUnsafe(value, metadata = {}) {
    await ensureReady();
    const content = toBuffer(value);
    if (content.length > maxObjectBytes) {
      throw Object.assign(new RangeError("Cache object exceeds the configured size limit."), { code: "N_INTERNET_CACHE_OBJECT_TOO_LARGE" });
    }
    const ttlMs = safeInteger(metadata.ttlMs, defaultTtlMs, 1000, 30 * 24 * 60 * 60 * 1000, "ttlMs");
    const hash = crypto.createHash("sha256").update(content).digest("hex");
    const dataFile = objectPath(hash, ".blob");
    const metaFile = objectPath(hash, ".json");
    const expiresAt = Number(now()) + ttlMs;
    await fs.mkdir(path.dirname(dataFile), { recursive: true, mode: 0o700 });
    const nonce = crypto.randomBytes(8).toString("hex");
    const tempData = dataFile + "." + nonce + ".tmp";
    const tempMeta = metaFile + "." + nonce + ".tmp";
    try {
      await fs.writeFile(tempData, content, { flag: "wx", mode: 0o600 });
      await fs.writeFile(tempMeta, JSON.stringify({
        version: 1,
        sha256: hash,
        sizeBytes: content.length,
        createdAt: Number(now()),
        lastAccessedAt: Number(now()),
        pinned: metadata.pinned === true,
        expiresAt,
        contentType: typeof metadata.contentType === "string" ? metadata.contentType.slice(0, 120) : "application/octet-stream"
      }), { flag: "wx", mode: 0o600 });
      await fs.rename(tempData, dataFile);
      await fs.rename(tempMeta, metaFile);
    } finally {
      await fs.rm(tempData, { force: true }).catch(() => {});
      await fs.rm(tempMeta, { force: true }).catch(() => {});
    }
    return Object.freeze({ sha256: hash, sizeBytes: content.length, expiresAt, cacheHit: false });
  }

  async function getUnsafe(hash) {
    await ensureReady();
    const dataFile = objectPath(hash, ".blob");
    const metaFile = objectPath(hash, ".json");
    let metadata;
    let content;
    try {
      metadata = JSON.parse(await fs.readFile(metaFile, "utf8"));
      if (metadata.version !== 1 || metadata.sha256 !== hash ||
          !Number.isSafeInteger(metadata.expiresAt) || !Number.isSafeInteger(metadata.sizeBytes)) {
        throw new Error("Invalid cache metadata.");
      }
      if (metadata.expiresAt <= Number(now())) {
        await Promise.all([fs.rm(dataFile, { force: true }), fs.rm(metaFile, { force: true })]);
        return null;
      }
      content = await fs.readFile(dataFile);
      const actualHash = crypto.createHash("sha256").update(content).digest("hex");
      if (content.length !== metadata.sizeBytes || actualHash !== hash) {
        await Promise.all([fs.rm(dataFile, { force: true }), fs.rm(metaFile, { force: true })]);
        return null;
      }
      metadata.lastAccessedAt = Number(now());
      await writeMetadataAtomic(metaFile, metadata);
      return Object.freeze({
        content,
        sha256: hash,
        sizeBytes: content.length,
        expiresAt: metadata.expiresAt,
        contentType: metadata.contentType || "application/octet-stream",
        cacheHit: true
      });
    } catch (error) {
      if (error && error.code === "ENOENT") return null;
      if (error instanceof SyntaxError) {
        await Promise.all([fs.rm(dataFile, { force: true }), fs.rm(metaFile, { force: true })]);
        return null;
      }
      throw error;
    }
  }

  async function removeUnsafe(hash) {
    await ensureReady();
    const dataFile = objectPath(hash, ".blob");
    const metaFile = objectPath(hash, ".json");
    const results = await Promise.all([
      fs.rm(dataFile, { force: true }),
      fs.rm(metaFile, { force: true })
    ]);
    return results.length === 2;
  }

  // Serialize all cache mutations and reads that update access metadata so quota
  // enforcement cannot race with writes, pin changes, or integrity cleanup.
  async function put(value, metadata = {}) {
    return serializeMutation(() => putUnsafe(value, metadata));
  }

  async function get(hash) {
    return serializeMutation(() => getUnsafe(hash));
  }

  async function remove(hash) {
    return serializeMutation(() => removeUnsafe(hash));
  }

  async function listEntries() {
    await ensureReady();
    const found = [];
    const prefixes = await fs.readdir(root, { withFileTypes: true });
    for (const prefix of prefixes) {
      if (!prefix.isDirectory() || !/^[a-f0-9]{2}$/.test(prefix.name)) continue;
      const directory = path.join(root, prefix.name);
      const files = await fs.readdir(directory);
      for (const name of files) {
        if (!name.endsWith(".json")) continue;
        const hash = name.slice(0, -5);
        if (!HASH_RE.test(hash) || hash.slice(0, 2) !== prefix.name) continue;
        try {
          const metadata = JSON.parse(await fs.readFile(path.join(directory, name), "utf8"));
          if (metadata.version !== 1 || metadata.sha256 !== hash ||
              !Number.isSafeInteger(metadata.sizeBytes) || metadata.sizeBytes < 0 ||
              !Number.isSafeInteger(metadata.expiresAt) ||
              !Number.isSafeInteger(metadata.lastAccessedAt === undefined ? metadata.createdAt : metadata.lastAccessedAt)) continue;
          const stat = await fs.stat(objectPath(hash, ".blob"));
          if (!stat.isFile() || stat.size !== metadata.sizeBytes) continue;
          found.push(Object.freeze({
            sha256: hash,
            sizeBytes: metadata.sizeBytes,
            lastAccessedAt: metadata.lastAccessedAt === undefined ? metadata.createdAt : metadata.lastAccessedAt,
            expiresAt: metadata.expiresAt,
            pinned: metadata.pinned === true,
            inUse: false
          }));
        } catch { /* Ignore incomplete, corrupt, or missing entries. */ }
      }
    }
    return found;
  }

  async function setPinned(hash, pinned) {
    await ensureReady();
    if (typeof pinned !== "boolean") throw new TypeError("pinned must be a boolean.");
    return serializeMutation(async () => {
      const metaFile = objectPath(hash, ".json");
      let metadata;
      try { metadata = JSON.parse(await fs.readFile(metaFile, "utf8")); }
      catch (error) { if (error && error.code === "ENOENT") return false; throw error; }
      if (metadata.version !== 1 || metadata.sha256 !== hash) return false;
      metadata.pinned = pinned;
      await writeMetadataAtomic(metaFile, metadata);
      return true;
    });
  }

  async function enforceQuota(options = {}) {
    await ensureReady();
    const { planNInternetCacheEviction } = require("./n-internet-cache-quota");
    return serializeMutation(async () => {
      const entries = await listEntries();
      const currentBytes = entries.reduce((sum, entry) => sum + entry.sizeBytes, 0);
      const maxBytes = safeInteger(options.maxBytes, options.maxBytes === undefined ? currentBytes : options.maxBytes, 0, Number.MAX_SAFE_INTEGER, "maxBytes");
      const plan = planNInternetCacheEviction({
        maxBytes,
        currentBytes,
        entries,
        now: Number(now()),
        protectedHashes: options.protectedHashes || []
      });
      const removed = [];
      for (const candidate of plan.evict) {
        const latest = (await listEntries()).find((entry) => entry.sha256 === candidate.sha256);
        if (!latest || latest.pinned || latest.inUse) continue;
        await removeUnsafe(candidate.sha256);
        removed.push(candidate.sha256);
      }
      const after = await listEntries();
      const remainingBytes = after.reduce((sum, entry) => sum + entry.sizeBytes, 0);
      return Object.freeze({
        maxBytes,
        beforeBytes: currentBytes,
        remainingBytes,
        removed: Object.freeze(removed),
        withinQuota: remainingBytes <= maxBytes,
        unreclaimableBytes: Math.max(0, remainingBytes - maxBytes)
      });
    });
  }

  async function checkHealth() {
    await ensureReady();
    return serializeMutation(async () => {
      const report = {
        healthy: true,
        inspectedAt: Number(now()),
        metadataFiles: 0,
        verifiedObjects: 0,
        expiredObjects: 0,
        corruptMetadata: 0,
        missingBlobs: 0,
        sizeMismatches: 0,
        hashMismatches: 0,
        orphanBlobs: 0,
        temporaryFiles: 0,
        verifiedBytes: 0,
        destructiveRepairsPerformed: 0
      };
      const prefixes = await fs.readdir(root, { withFileTypes: true });
      for (const prefix of prefixes) {
        if (!prefix.isDirectory() || !/^[a-f0-9]{2}$/.test(prefix.name)) continue;
        const directory = path.join(root, prefix.name);
        const files = await fs.readdir(directory);
        const metadataHashes = new Set();
        for (const name of files) {
          if (name.endsWith(".tmp")) {
            report.temporaryFiles += 1;
            continue;
          }
          if (name.endsWith(".json")) {
            const hash = name.slice(0, -5);
            if (!HASH_RE.test(hash) || hash.slice(0, 2) !== prefix.name) {
              report.corruptMetadata += 1;
              continue;
            }
            metadataHashes.add(hash);
            report.metadataFiles += 1;
            let metadata;
            try {
              metadata = JSON.parse(await fs.readFile(path.join(directory, name), "utf8"));
            } catch {
              report.corruptMetadata += 1;
              continue;
            }
            if (metadata.version !== 1 || metadata.sha256 !== hash ||
                !Number.isSafeInteger(metadata.sizeBytes) || metadata.sizeBytes < 0 ||
                !Number.isSafeInteger(metadata.createdAt) || metadata.createdAt < 0 ||
                !Number.isSafeInteger(metadata.lastAccessedAt) || metadata.lastAccessedAt < 0 ||
                !Number.isSafeInteger(metadata.expiresAt) || metadata.expiresAt < 0 ||
                typeof metadata.pinned !== "boolean" ||
                typeof metadata.contentType !== "string" || metadata.contentType.length > 120) {
              report.corruptMetadata += 1;
              continue;
            }
            if (metadata.expiresAt <= Number(now())) report.expiredObjects += 1;
            let content;
            try {
              content = await fs.readFile(objectPath(hash, ".blob"));
            } catch (error) {
              if (error && error.code === "ENOENT") report.missingBlobs += 1;
              else throw error;
              continue;
            }
            if (content.length !== metadata.sizeBytes) {
              report.sizeMismatches += 1;
              continue;
            }
            const actualHash = crypto.createHash("sha256").update(content).digest("hex");
            if (actualHash !== hash) {
              report.hashMismatches += 1;
              continue;
            }
            report.verifiedObjects += 1;
            report.verifiedBytes += content.length;
          } else if (name.endsWith(".blob")) {
            const hash = name.slice(0, -5);
            if (!HASH_RE.test(hash) || hash.slice(0, 2) !== prefix.name) {
              report.orphanBlobs += 1;
            } else {
              // Reconciled after metadata enumeration below.
            }
          }
        }
        for (const name of files) {
          if (!name.endsWith(".blob")) continue;
          const hash = name.slice(0, -5);
          if (HASH_RE.test(hash) && hash.slice(0, 2) === prefix.name && !metadataHashes.has(hash)) {
            report.orphanBlobs += 1;
          }
        }
      }
      report.healthy = report.corruptMetadata === 0 && report.missingBlobs === 0 &&
        report.sizeMismatches === 0 && report.hashMismatches === 0 &&
        report.orphanBlobs === 0 && report.temporaryFiles === 0;
      return Object.freeze(report);
    });
  }

  async function stats() {
    const entries = (await listEntries()).filter((entry) => entry.expiresAt > Number(now()));
    const bytes = entries.reduce((sum, entry) => sum + entry.sizeBytes, 0);
    return Object.freeze({
      objects: entries.length,
      bytes,
      maxObjectBytes,
      storage: "local-filesystem",
      upstreamRequiredForMisses: true
    });
  }

  return Object.freeze({ initialize, put, get, remove, listEntries, setPinned, enforceQuota, checkHealth, stats });
}

module.exports = { createNInternetEdgeCache };
