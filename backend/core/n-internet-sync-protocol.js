"use strict";

const crypto = require("node:crypto");

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const NONCE = /^[a-f0-9]{32}$/;
const HASH = /^[a-f0-9]{64}$/;

function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
}

function digest(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function mac(key, value) {
  return crypto.createHmac("sha256", key).update(value).digest("hex");
}

function safeEqualHex(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || !HASH.test(left) || !HASH.test(right)) return false;
  return crypto.timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

function validateId(value, name) {
  if (typeof value !== "string" || !ID.test(value)) throw new TypeError(name + " is invalid.");
  return value;
}

function createNInternetSyncProtocol(options = {}) {
  const now = options.now || Date.now;
  const maxPayloadBytes = options.maxPayloadBytes ?? 256 * 1024;
  const maxTtlMs = options.maxTtlMs ?? 5 * 60 * 1000;
  if (!Number.isSafeInteger(maxPayloadBytes) || maxPayloadBytes < 1 || maxPayloadBytes > 4 * 1024 * 1024) throw new RangeError("Invalid maxPayloadBytes.");
  if (!Number.isSafeInteger(maxTtlMs) || maxTtlMs < 1000 || maxTtlMs > 60 * 60 * 1000) throw new RangeError("Invalid maxTtlMs.");

  function createEnvelope(input = {}) {
    const key = Buffer.isBuffer(input.key) ? input.key : Buffer.from(String(input.key || ""), "base64url");
    if (key.length < 32) throw new TypeError("A node authentication key of at least 32 bytes is required.");
    const from = validateId(input.from, "from");
    const to = validateId(input.to, "to");
    const type = validateId(input.type, "type");
    const serializedPayload = JSON.stringify(input.payload);
    if (serializedPayload === undefined) throw new TypeError("A JSON-serializable payload is required.");
    const payloadText = canonical(JSON.parse(serializedPayload));
    const payloadBytes = Buffer.byteLength(payloadText);
    if (payloadBytes > maxPayloadBytes) throw new RangeError("Sync payload exceeds the configured limit.");
    const timestamp = Number(now());
    const ttlMs = input.ttlMs ?? maxTtlMs;
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1000 || ttlMs > maxTtlMs) throw new RangeError("Invalid envelope TTL.");
    const envelope = {
      version: 1,
      from,
      to,
      type,
      issuedAt: timestamp,
      expiresAt: timestamp + ttlMs,
      nonce: crypto.randomBytes(16).toString("hex"),
      payload: input.payload,
      payloadSha256: digest(payloadText)
    };
    envelope.signature = mac(key, canonical(envelope));
    return Object.freeze(envelope);
  }

  function createReplayGuard(guardOptions = {}) {
    const clock = guardOptions.now || now;
    const maxEntries = guardOptions.maxEntries ?? 10000;
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 100000) throw new RangeError("Invalid replay guard capacity.");
    const seen = new Map();
    return Object.freeze({
      accept(envelope) {
        const timestamp = Number(clock());
        for (const [nonce, expiry] of seen) if (expiry <= timestamp) seen.delete(nonce);
        if (seen.has(envelope.nonce)) return false;
        if (seen.size >= maxEntries) return false;
        seen.set(envelope.nonce, envelope.expiresAt);
        return true;
      },
      size() { return seen.size; }
    });
  }

  function verifyEnvelope(envelope, input = {}) {
    const key = Buffer.isBuffer(input.key) ? input.key : Buffer.from(String(input.key || ""), "base64url");
    if (!envelope || typeof envelope !== "object" || key.length < 32) return { valid:false, reason:"invalid_input" };
    if (envelope.version !== 1) return { valid:false, reason:"unsupported_version" };
    if (!ID.test(String(envelope.from || "")) || !ID.test(String(envelope.to || "")) || !ID.test(String(envelope.type || ""))) return { valid:false, reason:"invalid_identity" };
    if (input.expectedFrom && envelope.from !== input.expectedFrom) return { valid:false, reason:"sender_mismatch" };
    if (input.expectedTo && envelope.to !== input.expectedTo) return { valid:false, reason:"recipient_mismatch" };
    if (!NONCE.test(String(envelope.nonce || "")) || !HASH.test(String(envelope.payloadSha256 || ""))) return { valid:false, reason:"invalid_digest_or_nonce" };
    const timestamp = Number(now());
    if (!Number.isSafeInteger(envelope.issuedAt) || !Number.isSafeInteger(envelope.expiresAt) || envelope.expiresAt <= envelope.issuedAt || envelope.expiresAt - envelope.issuedAt > maxTtlMs) return { valid:false, reason:"invalid_time_window" };
    if (envelope.issuedAt > timestamp + 30_000) return { valid:false, reason:"issued_in_future" };
    if (envelope.expiresAt <= timestamp) return { valid:false, reason:"expired" };
    let payloadText;
    try {
      const serializedPayload = JSON.stringify(envelope.payload);
      if (serializedPayload === undefined) return { valid:false, reason:"payload_integrity_failed" };
      payloadText = canonical(JSON.parse(serializedPayload));
    } catch {
      return { valid:false, reason:"payload_integrity_failed" };
    }
    if (Buffer.byteLength(payloadText) > maxPayloadBytes || !safeEqualHex(digest(payloadText), envelope.payloadSha256)) return { valid:false, reason:"payload_integrity_failed" };
    const unsigned = { ...envelope };
    delete unsigned.signature;
    if (!safeEqualHex(mac(key, canonical(unsigned)), envelope.signature)) return { valid:false, reason:"signature_invalid" };
    if (input.replayGuard && !input.replayGuard.accept(envelope)) return { valid:false, reason:"replay_or_guard_full" };
    return { valid:true, from:envelope.from, to:envelope.to, type:envelope.type, payload:envelope.payload, expiresAt:envelope.expiresAt };
  }

  return Object.freeze({ createEnvelope, verifyEnvelope, createReplayGuard });
}

function resolveNInternetSyncConflict(input = {}) {
  const { baseVersion, serverVersion, localPayload, serverPayload } = input;
  if (typeof baseVersion !== "string" || !baseVersion || typeof serverVersion !== "string" || !serverVersion) {
    throw new TypeError("baseVersion and serverVersion are required.");
  }
  const localDigest = digest(canonical(localPayload));
  const serverDigest = digest(canonical(serverPayload));
  if (localDigest === serverDigest) return Object.freeze({ action:"duplicate", reason:"same_content", payload:serverPayload });
  if (baseVersion === serverVersion) return Object.freeze({ action:"apply_local", reason:"server_unchanged_since_base", payload:localPayload });
  return Object.freeze({
    action:"hold_conflict",
    reason:"both_sides_changed",
    baseVersion,
    serverVersion,
    localDigest,
    serverDigest,
    automaticOverwrite:false,
    requiresExplicitResolution:true
  });
}

module.exports = { createNInternetSyncProtocol, resolveNInternetSyncConflict, canonical };
