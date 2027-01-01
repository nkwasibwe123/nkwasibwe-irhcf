"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { verifyArchiveEntryStream } = require("./n-rendering-power-archive-stream");

async function* stream(...chunks) {
  for (const chunk of chunks) yield chunk;
}

test("archive stream verifier checks exact decoded byte count and returns SHA-256", async () => {
  const bytes = Buffer.from("safe source file");
  const result = await verifyArchiveEntryStream(
    { type: "file", uncompressedSize: bytes.length }, stream(bytes)
  );
  assert.equal(result.bytes, bytes.length);
  assert.equal(result.sha256, createHash("sha256").update(bytes).digest("hex"));
  assert.equal(Object.isFrozen(result), true);
});

test("archive stream verifier rejects short and oversized streams", async () => {
  await assert.rejects(
    verifyArchiveEntryStream({ type: "file", uncompressedSize: 5 }, stream(Buffer.from("abc"))),
    error => error.code === "N_RP_ARCHIVE_STREAM_SIZE_MISMATCH"
  );
  await assert.rejects(
    verifyArchiveEntryStream({ type: "file", uncompressedSize: 2 }, stream(Buffer.from("abc"))),
    error => error.code === "N_RP_ARCHIVE_STREAM_SIZE_MISMATCH"
  );
});

test("archive stream verifier enforces configured byte bounds", async () => {
  await assert.rejects(
    verifyArchiveEntryStream({ type: "file", uncompressedSize: 3 }, stream(Buffer.from("abc")), {
      maxEntryUncompressedBytes: 2
    }),
    error => error.code === "N_RP_ARCHIVE_LIMIT_EXCEEDED"
  );
});

test("archive stream verifier rejects non-byte chunks and non-file entries", async () => {
  await assert.rejects(
    verifyArchiveEntryStream({ type: "file", uncompressedSize: 1 }, stream("x")),
    error => error.code === "N_RP_ARCHIVE_STREAM_INVALID"
  );
  await assert.rejects(
    verifyArchiveEntryStream({ type: "directory", uncompressedSize: 0 }, stream()),
    error => error.code === "N_RP_ARCHIVE_STREAM_INVALID"
  );
});

test("archive stream verifier observes cancellation", async () => {
  const controller = new AbortController();
  async function* aborting() {
    yield Buffer.from("a");
    controller.abort();
    yield Buffer.from("b");
  }
  await assert.rejects(
    verifyArchiveEntryStream({ type: "file", uncompressedSize: 2 }, aborting(), {
      signal: controller.signal
    }),
    error => error.code === "N_RP_ARCHIVE_STREAM_ABORTED"
  );
});
