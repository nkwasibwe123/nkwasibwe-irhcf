"use strict";

const { createHash } = require("node:crypto");
const { DEFAULT_LIMITS } = require("./n-rendering-power-archive-policy");

function streamError(code, message) {
  return Object.assign(new Error(message), { code });
}

async function verifyArchiveEntryStream(entry, chunks, options = {}) {
  if (!entry || typeof entry !== "object" || entry.type !== "file" ||
      !Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 ||
      !chunks || typeof chunks[Symbol.asyncIterator] !== "function") {
    throw streamError("N_RP_ARCHIVE_STREAM_INVALID", "Archive file stream input is invalid.");
  }
  const maxBytes = options.maxEntryUncompressedBytes ?? DEFAULT_LIMITS.maxEntryUncompressedBytes;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || entry.uncompressedSize > maxBytes) {
    throw streamError("N_RP_ARCHIVE_LIMIT_EXCEEDED", "Archive file stream exceeds its configured byte limit.");
  }
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of chunks) {
    if (options.signal?.aborted) {
      throw streamError("N_RP_ARCHIVE_STREAM_ABORTED", "Archive file stream was aborted.");
    }
    if (!(Buffer.isBuffer(chunk) || chunk instanceof Uint8Array)) {
      throw streamError("N_RP_ARCHIVE_STREAM_INVALID", "Archive parser yielded a non-byte stream chunk.");
    }
    bytes += chunk.byteLength;
    if (!Number.isSafeInteger(bytes) || bytes > maxBytes || bytes > entry.uncompressedSize) {
      throw streamError("N_RP_ARCHIVE_STREAM_SIZE_MISMATCH", "Archive file stream exceeded its declared size.");
    }
    hash.update(chunk);
  }
  if (options.signal?.aborted) {
    throw streamError("N_RP_ARCHIVE_STREAM_ABORTED", "Archive file stream was aborted.");
  }
  if (bytes !== entry.uncompressedSize) {
    throw streamError("N_RP_ARCHIVE_STREAM_SIZE_MISMATCH", "Archive file stream did not match its declared size.");
  }
  return Object.freeze({ bytes, sha256: hash.digest("hex") });
}

module.exports = { verifyArchiveEntryStream };
