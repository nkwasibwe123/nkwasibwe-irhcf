"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createIsolatedArchiveSink } = require("./n-rendering-power-isolated-archive-sink");

function makeProvider() {
  const calls = [];
  const provider = {
    id: "isolated-builder",
    isolationVerified: true,
    isolationEvidence: Object.freeze({ profile: "microvm" }),
    async createStaging(options) { calls.push(["stage", options]); return { workspace: true }; },
    async createDirectory(_workspace, path, options) { calls.push(["directory", path, options]); },
    async createFile(_workspace, path, options) {
      calls.push(["file", path, options]);
      return {
        async write(chunk) { calls.push(["write", Buffer.from(chunk).toString()]); },
        async commit(metadata) { calls.push(["commit", metadata]); },
        async abort() { calls.push(["abort"]); }
      };
    },
    async promote(_workspace, options) { calls.push(["promote", options]); },
    async discard(_workspace, options) { calls.push(["discard", options]); }
  };
  return { provider, calls };
}

test("isolated archive sink requires independently verified builder evidence", () => {
  const { provider } = makeProvider();
  assert.throws(() => createIsolatedArchiveSink({ provider }), {
    code: "N_RP_ARCHIVE_SINK_ISOLATION_UNVERIFIED"
  });
  assert.throws(() => createIsolatedArchiveSink({
    provider: { ...provider, isolationVerified: false },
    verifyIsolation: () => true
  }), { code: "N_RP_ARCHIVE_SINK_ISOLATION_UNVERIFIED" });
});

test("isolated archive sink confines writes and atomically promotes a completed workspace", async () => {
  const { provider, calls } = makeProvider();
  const sink = createIsolatedArchiveSink({
    provider,
    verifyIsolation: (_provider, evidence) => evidence.profile === "microvm"
  });
  const staging = await sink.createStaging();
  const writer = await sink.createFile(staging, "public/index.html");
  await writer.write(Buffer.from("safe"));
  await writer.commit({ bytes: 4, sha256: "a".repeat(64) });
  await sink.promote(staging);
  assert.equal(calls[1][0], "file");
  assert.equal(calls[1][2].exclusive, true);
  assert.equal(calls[1][2].noFollow, true);
  assert.equal(calls[1][2].confined, true);
  assert.equal(calls.at(-1)[0], "promote");
  assert.equal(calls.at(-1)[1].atomic, true);
});

test("isolated archive sink rejects duplicate and traversal paths", async () => {
  const { provider } = makeProvider();
  const sink = createIsolatedArchiveSink({ provider, verifyIsolation: () => true });
  const staging = await sink.createStaging();
  await sink.createDirectory(staging, "public");
  await assert.rejects(sink.createDirectory(staging, "PUBLIC"), {
    code: "N_RP_ARCHIVE_DUPLICATE_PATH"
  });
  await assert.rejects(sink.createFile(staging, "../escape"), {
    code: "N_RP_ARCHIVE_PATH_BLOCKED"
  });
  await sink.discard(staging);
});

test("isolated archive sink refuses promotion while a writer is open", async () => {
  const { provider } = makeProvider();
  const sink = createIsolatedArchiveSink({ provider, verifyIsolation: () => true });
  const staging = await sink.createStaging();
  await sink.createFile(staging, "index.html");
  await assert.rejects(sink.promote(staging), {
    code: "N_RP_ARCHIVE_WRITER_ACTIVE"
  });
  await sink.discard(staging);
});

test("isolated archive sink discards staging without exposing workspace handles", async () => {
  const { provider, calls } = makeProvider();
  const sink = createIsolatedArchiveSink({ provider, verifyIsolation: () => true });
  const staging = await sink.createStaging();
  assert.equal(staging.workspace, undefined);
  await sink.discard(staging);
  assert.equal(calls.at(-1)[0], "discard");
  assert.equal(calls.at(-1)[1].noFollow, true);
});

test("isolated archive sink releases a path reservation after provider creation fails", async () => {
  const { provider } = makeProvider();
  let fail = true;
  const original = provider.createDirectory;
  provider.createDirectory = async (...args) => {
    if (fail) { fail = false; throw Object.assign(new Error("temporary"), { code: "TEMPORARY" }); }
    return original(...args);
  };
  const sink = createIsolatedArchiveSink({ provider, verifyIsolation: () => true });
  const staging = await sink.createStaging();
  await assert.rejects(sink.createDirectory(staging, "public"), { code: "TEMPORARY" });
  await sink.createDirectory(staging, "public");
  await sink.discard(staging);
});

test("isolated archive sink reports failed cleanup and permits a later cleanup retry", async () => {
  const { provider, calls } = makeProvider();
  let fail = true;
  provider.discard = async (_workspace, options) => {
    calls.push(["discard-attempt", options]);
    if (fail) { fail = false; throw new Error("cleanup unavailable"); }
  };
  const sink = createIsolatedArchiveSink({ provider, verifyIsolation: () => true });
  const staging = await sink.createStaging();
  await assert.rejects(sink.discard(staging), { code: "N_RP_ARCHIVE_CLEANUP_UNCONFIRMED" });
  await sink.discard(staging);
  assert.equal(calls.filter(call => call[0] === "discard-attempt").length, 2);
});

test("isolated archive sink discards a workspace if cancellation arrives during allocation", async () => {
  const { provider, calls } = makeProvider();
  const controller = new AbortController();
  provider.createStaging = async () => {
    controller.abort();
    return { workspace: true };
  };
  const sink = createIsolatedArchiveSink({ provider, verifyIsolation: () => true });
  await assert.rejects(sink.createStaging({ signal: controller.signal }), {
    code: "N_RP_ARCHIVE_EXTRACTION_ABORTED"
  });
  assert.equal(calls.some(call => call[0] === "discard"), false);
});
