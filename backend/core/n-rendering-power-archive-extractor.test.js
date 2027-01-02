"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { extractValidatedArchive } = require("./n-rendering-power-archive-extractor");

function createHarness({ entries, chunksByPath = {}, failCommit = false } = {}) {
  const calls = [];
  const parser = {
    async inspect() { calls.push("inspect"); return entries || [
      { path: "app", type: "directory", uncompressedSize: 0, compressedSize: 0 },
      { path: "app/index.js", type: "file", uncompressedSize: 3, compressedSize: 3 }
    ]; },
    async openEntry(_archive, entry) {
      calls.push("open:" + entry.path);
      return (async function* () {
        for (const chunk of chunksByPath[entry.path] || [Buffer.from("abc")]) yield chunk;
      })();
    }
  };
  const sink = {
    async createStaging() { calls.push("staging"); return { id: "private-stage" }; },
    async createDirectory(_stage, path) { calls.push("dir:" + path); },
    async createFile(_stage, path) {
      calls.push("file:" + path);
      return {
        async write(chunk) { calls.push("write:" + chunk.toString()); },
        async commit(meta) {
          calls.push("commit:" + meta.bytes + ":" + meta.sha256);
          if (failCommit) throw new Error("commit failure");
        },
        async abort() { calls.push("abort:" + path); }
      };
    },
    async promote() { calls.push("promote"); },
    async discard() { calls.push("discard"); }
  };
  return { parser, sink, calls };
}

test("archive extraction validates the full manifest before creating staging", async () => {
  const harness = createHarness({ entries: [
    { path: "../escape", type: "file", uncompressedSize: 1, compressedSize: 1 }
  ] });
  await assert.rejects(extractValidatedArchive(Buffer.from("x"), harness), {
    code: "N_RP_ARCHIVE_PATH_BLOCKED"
  });
  assert.equal(harness.calls.includes("staging"), false);
  assert.equal(harness.calls.includes("promote"), false);
});

test("archive extraction streams files, hashes bytes and atomically promotes staging", async () => {
  const harness = createHarness();
  const result = await extractValidatedArchive(Buffer.from("archive"), harness);
  assert.equal(result.promoted, true);
  assert.equal(result.entryCount, 2);
  assert.equal(harness.calls.includes("dir:app"), true);
  assert.equal(harness.calls.some(call => call.startsWith("commit:3:")), true);
  assert.equal(harness.calls.at(-1), "promote");
});

test("archive extraction aborts an incomplete file and discards staging", async () => {
  const harness = createHarness({ chunksByPath: { "app/index.js": [Buffer.from("ab")] } });
  await assert.rejects(extractValidatedArchive(Buffer.from("archive"), harness), {
    code: "N_RP_ARCHIVE_STREAM_SIZE_MISMATCH"
  });
  assert.equal(harness.calls.includes("abort:app/index.js"), true);
  assert.equal(harness.calls.includes("discard"), true);
  assert.equal(harness.calls.includes("promote"), false);
});

test("archive extraction discards staging when file commit fails", async () => {
  const harness = createHarness({ failCommit: true });
  await assert.rejects(extractValidatedArchive(Buffer.from("archive"), harness), /commit failure/);
  assert.equal(harness.calls.includes("abort:app/index.js"), true);
  assert.equal(harness.calls.includes("discard"), true);
  assert.equal(harness.calls.includes("promote"), false);
});

test("archive extraction retries one transient staging cleanup failure", async () => {
  const harness = createHarness({ chunksByPath: { "app/index.js": [Buffer.from("ab")] } });
  const discard = harness.sink.discard;
  let attempts = 0;
  harness.sink.discard = async (...args) => {
    attempts += 1;
    if (attempts === 1) throw new Error("transient cleanup transport failure");
    return discard(...args);
  };
  await assert.rejects(extractValidatedArchive(Buffer.from("archive"), harness), {
    code: "N_RP_ARCHIVE_STREAM_SIZE_MISMATCH"
  });
  assert.equal(attempts, 2);
});

test("archive extraction reports cleanup as unconfirmed when bounded retries fail", async () => {
  const harness = createHarness({ chunksByPath: { "app/index.js": [Buffer.from("ab")] } });
  harness.sink.discard = async () => { throw new Error("cleanup unavailable"); };
  await assert.rejects(extractValidatedArchive(Buffer.from("archive"), harness), {
    code: "N_RP_ARCHIVE_CLEANUP_UNCONFIRMED"
  });
});

test("archive extraction rejects a pre-aborted signal before parsing", async () => {
  const harness = createHarness();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(extractValidatedArchive(Buffer.from("archive"), {
    ...harness, signal: controller.signal
  }), { code: "N_RP_ARCHIVE_EXTRACTION_ABORTED" });
  assert.deepEqual(harness.calls, []);
});

test("archive extraction requires parser and atomic staging sink contracts", async () => {
  await assert.rejects(extractValidatedArchive(Buffer.from("archive"), {
    parser: {}, sink: {}
  }), { code: "N_RP_ARCHIVE_PARSER_UNAVAILABLE" });
});
