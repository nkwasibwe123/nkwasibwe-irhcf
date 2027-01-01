"use strict";

const DEFAULT_LIMITS = Object.freeze({
  maxEntries: 20000,
  maxTotalUncompressedBytes: 512 * 1024 * 1024,
  maxEntryUncompressedBytes: 128 * 1024 * 1024,
  maxCompressionRatio: 200,
  maxPathBytes: 1024,
  maxPathDepth: 32
});

function archiveError(code, message) {
  return Object.assign(new Error(message), { code });
}

function normalizeArchiveEntryPath(input, limits = DEFAULT_LIMITS) {
  if (typeof input !== "string" || input.length === 0 ||
      Buffer.byteLength(input, "utf8") > limits.maxPathBytes ||
      input.includes("\0") || input.includes("\\") ||
      /[\u0000-\u001f\u007f]/.test(input)) {
    throw archiveError("N_RP_ARCHIVE_PATH_INVALID", "Archive entry path is invalid.");
  }
  const path = input.normalize("NFC").replace(/^\.\//, "").replace(/\/$/, "");
  if (!path || Buffer.byteLength(path, "utf8") > limits.maxPathBytes) {
    throw archiveError("N_RP_ARCHIVE_PATH_INVALID", "Normalized archive entry path is invalid.");
  }
  if (path.startsWith("/") || /^[a-zA-Z]:/.test(path) ||
      path.startsWith("//") || path.includes(":")) {
    throw archiveError("N_RP_ARCHIVE_PATH_BLOCKED", "Archive entry path is absolute or platform-specific.");
  }
  const segments = path.split("/");
  if (segments.some(segment => !segment || segment === "." || segment === "..")) {
    throw archiveError("N_RP_ARCHIVE_PATH_BLOCKED", "Archive entry path contains an empty or traversing segment.");
  }
  if (segments.length > limits.maxPathDepth) {
    throw archiveError("N_RP_ARCHIVE_LIMIT_EXCEEDED", "Archive entry path is too deeply nested.");
  }
  return segments.join("/");
}

function validateArchiveEntries(entries, options = {}) {
  const limits = { ...DEFAULT_LIMITS, ...options };
  if (!Array.isArray(entries) || !Number.isInteger(limits.maxEntries) ||
      !Number.isSafeInteger(limits.maxTotalUncompressedBytes) ||
      !Number.isSafeInteger(limits.maxEntryUncompressedBytes) ||
      !Number.isFinite(limits.maxCompressionRatio) ||
      !Number.isInteger(limits.maxPathBytes) || !Number.isInteger(limits.maxPathDepth) ||
      Object.values(limits).some(value => value <= 0)) {
    throw archiveError("N_RP_ARCHIVE_MANIFEST_INVALID", "Archive manifest or limits are invalid.");
  }
  if (entries.length === 0 || entries.length > limits.maxEntries) {
    throw archiveError("N_RP_ARCHIVE_LIMIT_EXCEEDED", "Archive entry count is outside the permitted range.");
  }
  const seen = new Set();
  const folded = new Set();
  const pathTypes = new Map();
  let total = 0;
  const validated = entries.map(entry => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw archiveError("N_RP_ARCHIVE_MANIFEST_INVALID", "Archive entry metadata is invalid.");
    }
    const path = normalizeArchiveEntryPath(entry.path, limits);
    const type = entry.type;
    if (!["file", "directory"].includes(type)) {
      throw archiveError("N_RP_ARCHIVE_LINK_BLOCKED", "Archive links and special filesystem entries are not permitted.");
    }
    const foldedPath = path.toLowerCase();
    if (seen.has(path) || folded.has(foldedPath)) {
      throw archiveError("N_RP_ARCHIVE_DUPLICATE_PATH", "Archive contains duplicate or case-colliding paths.");
    }
    const segments = path.split("/");
    for (let index = 1; index < segments.length; index += 1) {
      const ancestor = segments.slice(0, index).join("/");
      if (pathTypes.get(ancestor.toLowerCase()) === "file") {
        throw archiveError("N_RP_ARCHIVE_PATH_CONFLICT", "Archive file path is also used as a parent directory.");
      }
    }
    const descendantPrefix = `${foldedPath}/`;
    if (type === "file" && [...folded].some(existing => existing.startsWith(descendantPrefix))) {
      throw archiveError("N_RP_ARCHIVE_PATH_CONFLICT", "Archive file path conflicts with an existing child path.");
    }
    seen.add(path);
    folded.add(foldedPath);
    pathTypes.set(foldedPath, type);
    const size = entry.uncompressedSize;
    const compressedSize = entry.compressedSize;
    if (!Number.isSafeInteger(size) || size < 0 ||
        !Number.isSafeInteger(compressedSize) || compressedSize < 0 ||
        size > limits.maxEntryUncompressedBytes) {
      throw archiveError("N_RP_ARCHIVE_LIMIT_EXCEEDED", "Archive entry size is invalid or exceeds its limit.");
    }
    if (type === "directory" && (size !== 0 || compressedSize !== 0)) {
      throw archiveError("N_RP_ARCHIVE_MANIFEST_INVALID", "Archive directory entries must have zero content size.");
    }
    if (type === "file" && size > 0 && compressedSize === 0) {
      throw archiveError("N_RP_ARCHIVE_COMPRESSION_RATIO", "Archive entry has an invalid zero-byte compressed size.");
    }
    if (compressedSize > 0 && size / compressedSize > limits.maxCompressionRatio) {
      throw archiveError("N_RP_ARCHIVE_COMPRESSION_RATIO", "Archive entry compression ratio exceeds its limit.");
    }
    total += size;
    if (!Number.isSafeInteger(total) || total > limits.maxTotalUncompressedBytes) {
      throw archiveError("N_RP_ARCHIVE_LIMIT_EXCEEDED", "Archive expanded size exceeds its total limit.");
    }
    return Object.freeze({ path, type, uncompressedSize: size, compressedSize });
  });
  return Object.freeze({
    entries: Object.freeze(validated),
    entryCount: validated.length,
    totalUncompressedBytes: total
  });
}

module.exports = { DEFAULT_LIMITS, normalizeArchiveEntryPath, validateArchiveEntries };
