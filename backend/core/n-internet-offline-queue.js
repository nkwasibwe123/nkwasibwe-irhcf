"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const KEY_RE = /^[A-Za-z0-9._:-]{8,160}$/;
const ID_RE = /^[a-f0-9]{32}$/;

function sameSecret(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function integer(value, fallback, min, max, name) {
  const result = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(result) || result < min || result > max) {
    throw new RangeError(name + " must be between " + min + " and " + max + ".");
  }
  return result;
}

function createNInternetOfflineQueue(options = {}) {
  if (!options.directory || !path.isAbsolute(String(options.directory))) {
    throw new TypeError("An absolute queue directory is required.");
  }
  const root = path.resolve(String(options.directory));
  const now = options.now || Date.now;
  const maxPayloadBytes = integer(options.maxPayloadBytes, 256 * 1024, 1, 4 * 1024 * 1024, "maxPayloadBytes");
  const maxAttempts = integer(options.maxAttempts, 12, 1, 100, "maxAttempts");
  const baseRetryMs = integer(options.baseRetryMs, 1000, 100, 60 * 60 * 1000, "baseRetryMs");
  const maxRetryMs = integer(options.maxRetryMs, 60 * 60 * 1000, baseRetryMs, 24 * 60 * 60 * 1000, "maxRetryMs");
  const leaseMs = integer(options.leaseMs, 60 * 1000, 1000, 60 * 60 * 1000, "leaseMs");
  const ownerId = String(options.ownerId || "local");
  if (ownerId.length > 128) throw new TypeError("ownerId is too long.");
  let ready = false;
  let mutationTail = Promise.resolve();
  function serializeMutation(operation) {
    const current = mutationTail.then(operation, operation);
    mutationTail = current.catch(() => {});
    return current;
  }

  function file(id) {
    if (!ID_RE.test(id)) throw new TypeError("Invalid queue item id.");
    return path.join(root, id.slice(0, 2), id + ".json");
  }
  async function init() {
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    ready = true;
  }
  async function ensure() { if (!ready) await init(); }
  async function read(id) {
    try {
      const item = JSON.parse(await fs.readFile(file(id), "utf8"));
      if (item.version !== 1 || item.id !== id || item.ownerId !== ownerId) return null;
      return item;
    } catch (error) {
      if (error && error.code === "ENOENT") return null;
      if (error instanceof SyntaxError) return null;
      throw error;
    }
  }
  async function write(item) {
    const destination = file(item.id);
    await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
    const temp = destination + "." + crypto.randomBytes(8).toString("hex") + ".tmp";
    try {
      await fs.writeFile(temp, JSON.stringify(item), { flag: "wx", mode: 0o600 });
      await fs.rename(temp, destination);
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {});
    }
  }
  async function all() {
    await ensure();
    const items = [];
    const dirs = await fs.readdir(root, { withFileTypes: true });
    for (const dir of dirs) {
      if (!dir.isDirectory() || !/^[a-f0-9]{2}$/.test(dir.name)) continue;
      const names = await fs.readdir(path.join(root, dir.name));
      for (const name of names) {
        if (!/^[a-f0-9]{32}\.json$/.test(name)) continue;
        const item = await read(name.slice(0, 32));
        if (item) items.push(item);
      }
    }
    return items;
  }
  async function enqueueUnsafe(input = {}) {
    await ensure();
    const key = String(input.idempotencyKey || "");
    if (!KEY_RE.test(key)) throw new TypeError("A valid idempotencyKey is required.");
    if (typeof input.type !== "string" || !/^[a-z][a-z0-9._-]{1,63}$/.test(input.type)) {
      throw new TypeError("A valid operation type is required.");
    }
    const payload = JSON.stringify(input.payload);
    if (payload === undefined || Buffer.byteLength(payload) > maxPayloadBytes) {
      throw new RangeError("Queue payload is missing or exceeds the size limit.");
    }
    const payloadSha256 = crypto.createHash("sha256").update(payload).digest("hex");
    const existing = (await all()).find(item => item.idempotencyKey === key);
    if (existing) {
      if (existing.type !== input.type || existing.payloadSha256 !== payloadSha256) {
        const error = new Error("Idempotency key was already used with different content.");
        error.code = "N_INTERNET_IDEMPOTENCY_CONFLICT";
        throw error;
      }
      return Object.freeze({ id: existing.id, state: existing.state, duplicate: true });
    }
    const id = crypto.randomBytes(16).toString("hex");
    const timestamp = Number(now());
    const item = {
      version: 1, id, ownerId, idempotencyKey: key, type: input.type,
      payloadJson: payload, payloadSha256, state: "pending", attempts: 0,
      createdAt: timestamp, updatedAt: timestamp, nextAttemptAt: timestamp,
      leaseUntil: 0, lastErrorCode: null, conflict: null
    };
    await write(item);
    return Object.freeze({ id, state: item.state, duplicate: false });
  }
  async function claimUnsafe(limit = 10) {
    await ensure();
    const count = integer(limit, 10, 1, 100, "limit");
    const timestamp = Number(now());
    const candidates = (await all())
      // An expired lease is reclaimable after a worker crash. This is at-least-once
      // delivery: operation handlers MUST enforce server-side idempotency.
      .filter(item =>
        (item.state === "pending" && item.nextAttemptAt <= timestamp && item.leaseUntil <= timestamp) ||
        (item.state === "leased" && item.leaseUntil <= timestamp)
      )
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
      .slice(0, count);
    const claimed = [];
    for (const item of candidates) {
      if (item.state === "leased") {
        item.attempts += 1;
        if (item.attempts >= maxAttempts) {
          item.state = "dead";
          item.leaseUntil = 0;
          item.leaseToken = null;
          item.lastErrorCode = "LEASE_EXPIRED_MAX_ATTEMPTS";
          item.updatedAt = timestamp;
          await write(item);
          continue;
        }
      }
      item.state = "leased";
      item.leaseToken = crypto.randomBytes(24).toString("base64url");
      item.leaseUntil = timestamp + leaseMs;
      item.updatedAt = timestamp;
      await write(item);
      claimed.push(Object.freeze({
        id: item.id, type: item.type, idempotencyKey: item.idempotencyKey,
        payload: JSON.parse(item.payloadJson), attempts: item.attempts,
        leaseUntil: item.leaseUntil, leaseToken: item.leaseToken
      }));
    }
    return claimed;
  }
  async function acknowledgeUnsafe(id, leaseToken) {
    await ensure();
    const item = await read(id);
    if (!item || item.state !== "leased" || item.leaseUntil <= Number(now()) ||
        typeof leaseToken !== "string" || !item.leaseToken ||
        !sameSecret(item.leaseToken, leaseToken)) return false;
    item.state = "done";
    item.payloadJson = "{}";
    item.leaseUntil = 0;
    item.leaseToken = null;
    item.updatedAt = Number(now());
    await write(item);
    return true;
  }
  async function retryUnsafe(id, errorCode = "UPSTREAM_UNAVAILABLE", leaseToken) {
    await ensure();
    const item = await read(id);
    if (!item || item.state !== "leased" || typeof leaseToken !== "string" ||
        !item.leaseToken || !crypto.timingSafeEqual(Buffer.from(item.leaseToken), Buffer.from(leaseToken))) return false;
    const timestamp = Number(now());
    item.attempts += 1;
    item.updatedAt = timestamp;
    item.leaseUntil = 0;
    item.leaseToken = null;
    item.lastErrorCode = String(errorCode).replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 80);
    if (item.attempts >= maxAttempts) {
      item.state = "dead";
    } else {
      item.state = "pending";
      const delay = Math.min(maxRetryMs, baseRetryMs * (2 ** Math.min(item.attempts - 1, 20)));
      item.nextAttemptAt = timestamp + delay;
    }
    await write(item);
    return true;
  }
  async function markConflictUnsafe(id, details = {}, leaseToken) {
    await ensure();
    const item = await read(id);
    if (!item || item.state !== "leased" || typeof leaseToken !== "string" ||
        !item.leaseToken || !crypto.timingSafeEqual(Buffer.from(item.leaseToken), Buffer.from(leaseToken))) return false;
    item.state = "conflict";
    item.leaseUntil = 0;
    item.leaseToken = null;
    item.updatedAt = Number(now());
    item.conflict = {
      code: String(details.code || "VERSION_CONFLICT").slice(0, 80),
      serverVersion: details.serverVersion === undefined ? null : String(details.serverVersion).slice(0, 160),
      detectedAt: Number(now())
    };
    await write(item);
    return true;
  }
  async function resolveConflictUnsafe(id, resolution) {
    await ensure();
    const item = await read(id);
    if (!item || item.state !== "conflict") return false;
    if (!resolution || !["retry", "discard"].includes(resolution.action)) {
      throw new TypeError("Conflict resolution must explicitly be retry or discard.");
    }
    if (resolution.action === "discard") {
      await fs.rm(file(id), { force: true });
      return true;
    }
    item.state = "pending";
    item.conflict = null;
    item.attempts = 0;
    item.nextAttemptAt = Number(now());
    item.updatedAt = Number(now());
    await write(item);
    return true;
  }
  async function status() {
    const items = await all();
    const counts = { pending: 0, leased: 0, conflict: 0, dead: 0, done: 0 };
    let bytes = 0;
    for (const item of items) {
      if (Object.prototype.hasOwnProperty.call(counts, item.state)) counts[item.state] += 1;
      bytes += Buffer.byteLength(item.payloadJson);
    }
    return Object.freeze({ total: items.length, counts, payloadBytes: bytes, persistent: "local-filesystem", automaticConflictOverwrite: false });
  }
  return Object.freeze({
    initialize: init,
    enqueue: input => serializeMutation(() => enqueueUnsafe(input)),
    claim: limit => serializeMutation(() => claimUnsafe(limit)),
    acknowledge: (id, leaseToken) => serializeMutation(() => acknowledgeUnsafe(id, leaseToken)),
    retry: (id, code, leaseToken) => serializeMutation(() => retryUnsafe(id, code, leaseToken)),
    markConflict: (id, details, leaseToken) => serializeMutation(() => markConflictUnsafe(id, details, leaseToken)),
    resolveConflict: (id, resolution) => serializeMutation(() => resolveConflictUnsafe(id, resolution)),
    status
  });
}

module.exports = { createNInternetOfflineQueue };
