"use strict";

const zlib = require("node:zlib");

const TEXT_TYPES = new Set([
  "text/plain", "text/html", "text/css", "text/javascript", "application/javascript",
  "application/json", "application/xml", "text/xml", "image/svg+xml"
]);
const MEDIA_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "video/mp4", "audio/mpeg"]);

function finiteNonNegative(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(name + " must be a non-negative safe integer.");
  return value;
}

function evaluateNInternetDataSaver(input = {}) {
  const contentType = typeof input.contentType === "string" ? input.contentType.split(";")[0].trim().toLowerCase() : "";
  const sizeBytes = finiteNonNegative(input.sizeBytes, "sizeBytes");
  const budgetRemainingBytes = input.budgetRemainingBytes === undefined
    ? Number.MAX_SAFE_INTEGER
    : finiteNonNegative(input.budgetRemainingBytes, "budgetRemainingBytes");
  const optedIn = input.userOptIn === true && input.ownerEnabled === true;
  const protectedPayload = input.encrypted === true || input.tlsOpaque === true ||
    input.contentEncoding === "encrypted" || input.contentEncoding === "unknown";
  const result = {
    allowed: optedIn && !protectedPayload && sizeBytes <= budgetRemainingBytes,
    action: "unchanged",
    reason: "data_saver_not_explicitly_enabled",
    estimatedSavingsBytes: 0,
    requiresMeasurement: true
  };
  if (!optedIn) return Object.freeze(result);
  if (protectedPayload) return Object.freeze({ ...result, reason: "opaque_or_encrypted_content_must_not_be_modified" });
  if (sizeBytes > budgetRemainingBytes) return Object.freeze({ ...result, reason: "user_or_device_budget_exhausted" });
  if (input.contentEncoding && !["identity", "gzip", "br", "deflate"].includes(input.contentEncoding)) {
    return Object.freeze({ ...result, reason: "unsupported_existing_content_encoding" });
  }
  if (input.contentEncoding && input.contentEncoding !== "identity") {
    return Object.freeze({ ...result, reason: "already_compressed_content_is_unchanged" });
  }
  if (TEXT_TYPES.has(contentType) && sizeBytes >= 1024 && input.compressionSupported === true) {
    return Object.freeze({ ...result, action: "compress_text_at_application_boundary", reason: "opted_in_text_compression_candidate" });
  }
  if (MEDIA_TYPES.has(contentType) && input.mediaAdaptationSupported === true) {
    return Object.freeze({ ...result, action: "offer_lower_media_quality", reason: "opted_in_media_adaptation_candidate" });
  }
  if (input.batchable === true && input.operationIsIdempotent === true) {
    return Object.freeze({ ...result, action: "batch_idempotent_updates", reason: "safe_batch_candidate" });
  }
  if (input.deduplicationSupported === true && input.contentDigestVerified === true) {
    return Object.freeze({ ...result, action: "deduplicate_verified_content", reason: "verified_deduplication_candidate" });
  }
  return Object.freeze({ ...result, allowed: true, reason: "no_safe_optimization_available" });
}


function acceptsGzip(header) {
  if (typeof header !== "string") return false;
  return header.split(",").some((part) => {
    const [coding, ...parameters] = part.trim().toLowerCase().split(";");
    if (coding.trim() !== "gzip") return false;
    const q = parameters.find((value) => /^\\s*q\\s*=/.test(value));
    if (!q) return true;
    const match = q.match(/^\\s*q\\s*=\\s*(0(?:\\.\\d{0,3})?|1(?:\\.0{0,3})?)\\s*$/);
    return Boolean(match && Number(match[1]) > 0);
  });
}

function compressNInternetTextPayload(input = {}) {
  const raw = Buffer.isBuffer(input.body) ? Buffer.from(input.body)
    : typeof input.body === "string" ? Buffer.from(input.body, "utf8")
      : input.body instanceof Uint8Array ? Buffer.from(input.body)
        : null;
  if (!raw) throw new TypeError("body must be a string, Buffer, or Uint8Array.");
  const maxPayloadBytes = input.maxPayloadBytes === undefined ? 8 * 1024 * 1024
    : finiteNonNegative(input.maxPayloadBytes, "maxPayloadBytes");
  const minSavingsBytes = input.minSavingsBytes === undefined ? 64
    : finiteNonNegative(input.minSavingsBytes, "minSavingsBytes");
  const contentType = typeof input.contentType === "string"
    ? input.contentType.split(";")[0].trim().toLowerCase() : "";
  const unchanged = (reason) => Object.freeze({
    applied: false, reason, body: raw, contentEncoding: input.contentEncoding || "identity",
    inputBytes: raw.length, outputBytes: raw.length, savingsBytes: 0
  });
  if (input.userOptIn !== true || input.ownerEnabled !== true) return unchanged("data_saver_not_explicitly_enabled");
  if (input.encrypted === true || input.tlsOpaque === true ||
      input.contentEncoding === "encrypted" || input.contentEncoding === "unknown") {
    return unchanged("opaque_or_encrypted_content_must_not_be_modified");
  }
  if (input.contentEncoding && input.contentEncoding !== "identity") {
    return unchanged("existing_content_encoding_must_remain_unchanged");
  }
  if (!TEXT_TYPES.has(contentType)) return unchanged("content_type_not_eligible_for_text_compression");
  if (!acceptsGzip(input.acceptEncoding)) return unchanged("client_does_not_accept_gzip");
  if (raw.length > maxPayloadBytes) return unchanged("payload_exceeds_compression_limit");
  if (raw.length < 1024) return unchanged("payload_below_compression_threshold");
  if (input.budgetRemainingBytes !== undefined &&
      raw.length > finiteNonNegative(input.budgetRemainingBytes, "budgetRemainingBytes")) {
    return unchanged("user_or_device_budget_exhausted");
  }
  const compressed = zlib.gzipSync(raw, { level: zlib.constants.Z_BEST_SPEED, mtime: 0 });
  const savingsBytes = raw.length - compressed.length;
  if (savingsBytes < minSavingsBytes) return unchanged("compression_did_not_meet_minimum_savings");
  return Object.freeze({
    applied: true, reason: "gzip_compression_measured_at_application_boundary",
    body: compressed, contentEncoding: "gzip", inputBytes: raw.length,
    outputBytes: compressed.length, savingsBytes
  });
}

module.exports = { evaluateNInternetDataSaver, compressNInternetTextPayload, acceptsGzip };
