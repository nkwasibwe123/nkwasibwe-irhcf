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

  async function put(value, metadata = {}) {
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

  async function get(hash) {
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

  async function remove(hash) {
    await ensureReady();
    const dataFile = objectPath(hash, ".blob");
    const metaFile = objectPath(hash, ".json");
    const results = await Promise.all([
      fs.rm(dataFile, { force: true }),
      fs.rm(metaFile, { force: true })
    ]);
    return results.length === 2;
  }

  async function stats() {
    await ensureReady();
    let objects = 0;
    let bytes = 0;
    const prefixes = await fs.readdir(root, { withFileTypes: true });
    for (const prefix of prefixes) {
      if (!prefix.isDirectory() || !/^[a-f0-9]{2}$/.test(prefix.name)) continue;
      const entries = await fs.readdir(path.join(root, prefix.name));
      for (const entry of entries) {
        if (!entry.endsWith(".json")) continue;
        try {
          const metadata = JSON.parse(await fs.readFile(path.join(root, prefix.name, entry), "utf8"));
          if (metadata.version === 1 && Number.isSafeInteger(metadata.sizeBytes) && metadata.expiresAt > Number(now())) {
            objects += 1;
            bytes += metadata.sizeBytes;
          }
        } catch { /* Ignore incomplete or corrupt metadata in diagnostics. */ }
      }
    }
    return Object.freeze({ objects, bytes, maxObjectBytes, storage: "local-filesystem", upstreamRequiredForMisses: true });
  }

  return Object.freeze({ initialize, put, get, remove, stats });
}

module.exports = { createNInternetEdgeCache };
