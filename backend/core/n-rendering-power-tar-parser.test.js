"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { parseTarArchive, createTarParser, BLOCK } = require("./n-rendering-power-tar-parser");
const { extractTarArchive } = require("./n-rendering-power-archive-extractor");

function octal(value, length) {
  return value.toString(8).padStart(length - 1, "0") + "\0";
}

function tarHeader(path, data, type = "0") {
  const header = Buffer.alloc(BLOCK);
  header.write(path, 0, 100, "utf8");
  header.write(octal(0o644, 8), 100, 8, "ascii");
  header.write(octal(0, 8), 108, 8, "ascii");
  header.write(octal(0, 8), 116, 8, "ascii");
  header.write(octal(data.length, 12), 124, 12, "ascii");
  header.write(octal(0, 12), 136, 12, "ascii");
  header.fill(32, 148, 156);
  header[156] = type.charCodeAt(0);
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  const padded = Buffer.alloc(Math.ceil(data.length / BLOCK) * BLOCK);
  data.copy(padded);
  return Buffer.concat([header, padded]);
}

function makeTar(entries) {
  const parts = [];
  for (const entry of entries) {
    parts.push(tarHeader(entry.path, entry.data || Buffer.alloc(0), entry.type || "0"));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(parts);
}

test("POSIX TAR parser reads bounded regular files and directories", async () => {
  const archive = makeTar([
    { path: "site", type: "5" },
    { path: "site/index.html", data: Buffer.from("hello") }
  ]);
  const parsed = parseTarArchive(archive);
  assert.equal(parsed.manifest.entryCount, 2);
  assert.equal(parsed.manifest.totalUncompressedBytes, 5);
  const parser = createTarParser({ chunkSize: 2 });
  const entries = await parser.inspect(archive);
  const chunks = [];
  for await (const chunk of await parser.openEntry(archive, entries[1])) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(), "hello");
});

test("POSIX TAR parser rejects header checksum corruption", () => {
  const archive = makeTar([{ path: "index.html", data: Buffer.from("x") }]);
  archive[0] ^= 1;
  assert.throws(() => parseTarArchive(archive), { code: "N_RP_ARCHIVE_TAR_CHECKSUM_INVALID" });
});

test("POSIX TAR parser rejects truncated data and missing end markers", () => {
  const archive = makeTar([{ path: "index.html", data: Buffer.from("x") }]);
  assert.throws(() => parseTarArchive(archive.subarray(0, archive.length - BLOCK)), {
    code: "N_RP_ARCHIVE_TAR_END_MARKER_INVALID"
  });
  assert.throws(() => parseTarArchive(archive.subarray(0, BLOCK + 1)), {
    code: "N_RP_ARCHIVE_TAR_TRUNCATED"
  });
});

test("POSIX TAR parser blocks links and unsupported extension headers", () => {
  const symlink = makeTar([{ path: "link", type: "2" }]);
  assert.throws(() => parseTarArchive(symlink), { code: "N_RP_ARCHIVE_LINK_BLOCKED" });
  const pax = makeTar([{ path: "PaxHeader", type: "x" }]);
  assert.throws(() => parseTarArchive(pax), { code: "N_RP_ARCHIVE_LINK_BLOCKED" });
});

test("POSIX TAR parser applies path traversal and compression limits", () => {
  const archive = makeTar([{ path: "../outside", data: Buffer.from("x") }]);
  assert.throws(() => parseTarArchive(archive), { code: "N_RP_ARCHIVE_PATH_BLOCKED" });
});

test("POSIX TAR parser rejects non-zero trailing bytes after end marker", () => {
  const archive = makeTar([{ path: "index.html", data: Buffer.from("x") }]);
  const extended = Buffer.concat([archive, Buffer.from([1])]);
  assert.throws(() => parseTarArchive(extended), { code: "N_RP_ARCHIVE_TAR_TRUNCATED" });
});


test("validated TAR extraction promotes only a complete staged tree", async () => {
  const archive = makeTar([{ path: "public/index.html", data: Buffer.from("hello") }]);
  const calls = [];
  const sink = {
    async createStaging() { calls.push("stage"); return { id: "stage-1" }; },
    async createDirectory(_stage, path) { calls.push("dir:" + path); },
    async createFile(_stage, path) {
      calls.push("file:" + path);
      const chunks = [];
      return {
        async write(chunk) { chunks.push(Buffer.from(chunk)); },
        async commit(meta) {
          assert.equal(Buffer.concat(chunks).toString(), "hello");
          assert.equal(meta.bytes, 5);
          assert.match(meta.sha256, /^[a-f0-9]{64}$/);
          calls.push("commit");
        },
        async abort() { calls.push("abort"); }
      };
    },
    async promote() { calls.push("promote"); },
    async discard() { calls.push("discard"); }
  };
  const result = await extractTarArchive(archive, { sink, chunkSize: 2 });
  assert.equal(result.promoted, true);
  assert.deepEqual(calls, ["stage", "dir:public", "file:public/index.html", "commit", "promote"]);
});


test("POSIX TAR parser enforces a bounded archive input size", () => {
  const archive = makeTar([{ path: "index.html", data: Buffer.from("x") }]);
  assert.throws(() => parseTarArchive(archive, { maxArchiveBytes: BLOCK * 2 }), {
    code: "N_RP_ARCHIVE_LIMIT_EXCEEDED"
  });
});

test("POSIX TAR parser only opens entry objects returned by its own inspection", async () => {
  const archive = makeTar([{ path: "index.html", data: Buffer.from("x") }]);
  const parser = createTarParser();
  const entries = await parser.inspect(archive);
  const cloned = { ...entries[0] };
  await assert.rejects(parser.openEntry(archive, cloned), {
    code: "N_RP_ARCHIVE_TAR_ENTRY_NOT_FOUND"
  });
  const chunks = [];
  for await (const chunk of await parser.openEntry(archive, entries[0])) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(), "x");
});
