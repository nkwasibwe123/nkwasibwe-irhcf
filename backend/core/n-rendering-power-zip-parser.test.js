"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { deflateRawSync } = require("node:zlib");
const { parseZipArchive, createZipParser } = require("./n-rendering-power-zip-parser");
const { extractZipArchive } = require("./n-rendering-power-archive-extractor");

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let value = n;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  CRC_TABLE[n] = value >>> 0;
}
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function makeZip(path, input, { method = 0, flags = 0, mode = 0 } = {}) {
  const name = Buffer.from(path);
  const data = Buffer.from(input);
  const compressed = method === 8 ? deflateRawSync(data) : data;
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(flags, 6);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const localRecord = Buffer.concat([local, name, compressed]);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE((mode ? 3 : 0) << 8 | 20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(flags, 8);
  central.writeUInt16LE(method, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(mode ? mode << 16 : 0, 38);
  const centralRecord = Buffer.concat([central, name]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(centralRecord.length, 12);
  end.writeUInt32LE(localRecord.length, 16);
  return Buffer.concat([localRecord, centralRecord, end]);
}

test("ZIP parser streams stored and DEFLATE entries with CRC validation", async () => {
  for (const method of [0, 8]) {
    const archive = makeZip("public/index.html", "hello ZIP", { method });
    const parser = createZipParser({ chunkSize: 2 });
    const entries = await parser.inspect(archive);
    const chunks = [];
    for await (const chunk of await parser.openEntry(archive, entries[0])) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString(), "hello ZIP");
    assert.equal(parseZipArchive(archive).manifest.entryCount, 1);
  }
});

test("ZIP parser rejects traversal paths before extraction", () => {
  assert.throws(() => parseZipArchive(makeZip("../escape", "x")), {
    code: "N_RP_ARCHIVE_PATH_BLOCKED"
  });
});

test("ZIP parser rejects encrypted and unsupported compression entries", () => {
  assert.throws(() => parseZipArchive(makeZip("secret", "x", { flags: 1 })), {
    code: "N_RP_ARCHIVE_ZIP_ENCRYPTION_BLOCKED"
  });
  assert.throws(() => parseZipArchive(makeZip("file", "x", { method: 99 })), {
    code: "N_RP_ARCHIVE_ZIP_METHOD_UNSUPPORTED"
  });
  assert.throws(() => parseZipArchive(makeZip("file", "x", { flags: 0x0008 })), {
    code: "N_RP_ARCHIVE_ZIP_FLAGS_UNSUPPORTED"
  });
});

test("ZIP parser rejects Unix symlink entries", () => {
  assert.throws(() => parseZipArchive(makeZip("link", "", { mode: 0o120777 })), {
    code: "N_RP_ARCHIVE_LINK_BLOCKED"
  });
});

test("ZIP parser rejects corrupt entry content by CRC", async () => {
  const archive = makeZip("index.html", "hello");
  const centralOffset = archive.readUInt32LE(42);
  const dataOffset = 30 + archive.readUInt16LE(26) + archive.readUInt16LE(28);
  archive[dataOffset] ^= 1;
  const parser = createZipParser();
  const entries = await parser.inspect(archive);
  await assert.rejects(async () => {
    for await (const _chunk of await parser.openEntry(archive, entries[0])) { /* drain for CRC */ }
  }, { code: "N_RP_ARCHIVE_ZIP_CRC_INVALID" });
  assert.ok(centralOffset > dataOffset);
});

test("ZIP parser enforces archive input bounds and rejects malformed directories", () => {
  const archive = makeZip("index.html", "x");
  assert.throws(() => parseZipArchive(archive, { maxArchiveBytes: 22 }), {
    code: "N_RP_ARCHIVE_LIMIT_EXCEEDED"
  });
  const malformed = Buffer.from(archive);
  malformed[malformed.readUInt32LE(42)] = 0;
  assert.throws(() => parseZipArchive(malformed), {
    code: "N_RP_ARCHIVE_ZIP_DIRECTORY_INVALID"
  });
});


test("ZIP extraction verifies streamed content before atomic staging promotion", async () => {
  const archive = makeZip("public/index.html", "zip site", { method: 8 });
  const calls = [];
  let written = "";
  const sink = {
    async createStaging() { calls.push("stage"); return { id: "zip-stage" }; },
    async createDirectory(_stage, path) { calls.push("dir:" + path); },
    async createFile(_stage, path) {
      calls.push("file:" + path);
      return {
        async write(chunk) { written += chunk.toString(); },
        async commit(meta) {
          assert.equal(meta.bytes, 8);
          assert.match(meta.sha256, /^[a-f0-9]{64}$/);
          calls.push("commit");
        },
        async abort() { calls.push("abort"); }
      };
    },
    async promote() { calls.push("promote"); },
    async discard() { calls.push("discard"); }
  };
  const result = await extractZipArchive(archive, { sink });
  assert.equal(result.promoted, true);
  assert.equal(written, "zip site");
  assert.deepEqual(calls, ["stage", "file:public/index.html", "commit", "promote"]);
});
