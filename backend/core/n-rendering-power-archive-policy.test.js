"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeArchiveEntryPath, validateArchiveEntries } = require("./n-rendering-power-archive-policy");

function entry(path, overrides = {}) {
  return { path, type: "file", uncompressedSize: 10, compressedSize: 10, ...overrides };
}

test("archive path policy accepts safe relative paths and normalizes a leading dot segment", () => {
  assert.equal(normalizeArchiveEntryPath("./package/src/index.js"), "package/src/index.js");
  assert.equal(normalizeArchiveEntryPath("package/src/"), "package/src");
});

test("archive path policy rejects traversal, absolute, drive, backslash and control paths", () => {
  for (const path of ["../escape", "package/../../escape", "/etc/passwd", "C:/Windows/file", "\\\\server\\share", "package\\..\\escape", "package/\0file", "package/\nfile", "package//file", "package/./file"]) {
    assert.throws(() => normalizeArchiveEntryPath(path), error =>
      ["N_RP_ARCHIVE_PATH_INVALID", "N_RP_ARCHIVE_PATH_BLOCKED"].includes(error.code));
  }
});

test("archive manifest rejects symlinks, hardlinks and special file types", () => {
  for (const type of ["symlink", "hardlink", "fifo", "device", "socket"]) {
    assert.throws(() => validateArchiveEntries([entry("package/link", { type })]),
      error => error.code === "N_RP_ARCHIVE_LINK_BLOCKED");
  }
});

test("archive manifest rejects duplicate and case-colliding paths", () => {
  assert.throws(() => validateArchiveEntries([entry("package/A.js"), entry("package/A.js")]),
    error => error.code === "N_RP_ARCHIVE_DUPLICATE_PATH");
  assert.throws(() => validateArchiveEntries([entry("package/A.js"), entry("package/a.js")]),
    error => error.code === "N_RP_ARCHIVE_DUPLICATE_PATH");
});

test("archive manifest enforces per-file, total-size, entry-count and compression-ratio limits", () => {
  assert.throws(() => validateArchiveEntries([entry("package/a", { uncompressedSize: 20, compressedSize: 1 })]),
    error => error.code === "N_RP_ARCHIVE_COMPRESSION_RATIO");
  assert.throws(() => validateArchiveEntries([entry("package/a", { uncompressedSize: 9, compressedSize: 0 })]),
    error => error.code === "N_RP_ARCHIVE_COMPRESSION_RATIO");
  assert.throws(() => validateArchiveEntries([entry("package/a", { uncompressedSize: 11 })], { maxEntryUncompressedBytes: 10 }),
    error => error.code === "N_RP_ARCHIVE_LIMIT_EXCEEDED");
  assert.throws(() => validateArchiveEntries([entry("package/a"), entry("package/b")], { maxTotalUncompressedBytes: 15 }),
    error => error.code === "N_RP_ARCHIVE_LIMIT_EXCEEDED");
  assert.throws(() => validateArchiveEntries([entry("package/a"), entry("package/b")], { maxEntries: 1 }),
    error => error.code === "N_RP_ARCHIVE_LIMIT_EXCEEDED");
});

test("archive manifest rejects invalid sizes and directory payloads", () => {
  assert.throws(() => validateArchiveEntries([entry("package/a", { uncompressedSize: -1 })]),
    error => error.code === "N_RP_ARCHIVE_LIMIT_EXCEEDED");
  assert.throws(() => validateArchiveEntries([entry("package", { type: "directory", uncompressedSize: 1 })]),
    error => error.code === "N_RP_ARCHIVE_MANIFEST_INVALID");
});

test("archive manifest returns frozen normalized metadata", () => {
  const result = validateArchiveEntries([
    entry("package/src/index.js"),
    entry("package/node_modules", { type: "directory", uncompressedSize: 0, compressedSize: 0 })
  ]);
  assert.equal(result.entryCount, 2);
  assert.equal(result.totalUncompressedBytes, 10);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.entries), true);
  assert.equal(Object.isFrozen(result.entries[0]), true);
});

test("archive manifest rejects file-versus-directory parent conflicts in either order", () => {
  assert.throws(() => validateArchiveEntries([
    entry("package/src"), entry("package/src/index.js")
  ]), error => error.code === "N_RP_ARCHIVE_PATH_CONFLICT");
  assert.throws(() => validateArchiveEntries([
    entry("package/src/index.js"), entry("package/src")
  ]), error => error.code === "N_RP_ARCHIVE_PATH_CONFLICT");
});

test("archive manifest rejects case-folded parent conflicts", () => {
  assert.throws(() => validateArchiveEntries([
    entry("Package/src"), entry("package/src/index.js")
  ]), error => error.code === "N_RP_ARCHIVE_PATH_CONFLICT");
});

test("archive paths normalize Unicode to NFC before collision checks", () => {
  const composed = "package/caf\\u00e9.txt";
  const decomposed = "package/cafe\\u0301.txt";
  assert.throws(() => validateArchiveEntries([entry(composed), entry(decomposed)]),
    error => error.code === "N_RP_ARCHIVE_DUPLICATE_PATH");
});

test("archive directories cannot declare compressed payload bytes", () => {
  assert.throws(() => validateArchiveEntries([
    entry("package/assets", { type: "directory", uncompressedSize: 0, compressedSize: 1 })
  ]), error => error.code === "N_RP_ARCHIVE_MANIFEST_INVALID");
});
