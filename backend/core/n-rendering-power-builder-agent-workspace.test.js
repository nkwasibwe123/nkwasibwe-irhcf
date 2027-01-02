"use strict";

const { createHash } = require("node:crypto");
const test = require("node:test");
const assert = require("node:assert/strict");
const { createIsolatedBuilderWorkspaceProvider, REQUIRED_OPERATIONS } = require("./n-rendering-power-builder-agent-workspace");
const { createIsolatedArchiveSink } = require("./n-rendering-power-isolated-archive-sink");
const { extractTarArchive } = require("./n-rendering-power-archive-extractor");

function makeAgent() {
  const calls = [];
  const files = new Map();
  const agent = {
    id: "attested-local-builder",
    isolationVerified: true,
    isolationEvidence: Object.freeze({ profile: "microvm", keyId: "test-key" }),
    operations: [...REQUIRED_OPERATIONS],
    async request(request, options) {
      calls.push({ request, options });
      const p = request.payload;
      if (request.operation === "workspace.create") return { ok: true, data: { workspaceId: "workspace_1234567890" } };
      if (request.operation === "workspace.file.open") {
        files.set("writer_1234567890", []);
        return { ok: true, data: { writerId: "writer_1234567890" } };
      }
      if (request.operation === "workspace.file.write") {
        files.get(p.writerId).push(Buffer.from(p.bytesBase64, "base64"));
        return { ok: true, data: {} };
      }
      if (request.operation === "workspace.file.commit") return { ok: true, data: {} };
      if (request.operation === "workspace.file.abort") return { ok: true, data: {} };
      if (request.operation === "workspace.mkdir") return { ok: true, data: {} };
      if (request.operation === "workspace.promote") return { ok: true, data: {} };
      if (request.operation === "workspace.discard") return { ok: true, data: {} };
      return { ok: false, code: "N_RP_TEST_UNEXPECTED_OPERATION" };
    }
  };
  return { agent, calls, files };
}

test("builder workspace provider requires independent isolation and complete agent capabilities", () => {
  const { agent } = makeAgent();
  assert.throws(() => createIsolatedBuilderWorkspaceProvider({ agent }), {
    code: "N_RP_BUILDER_AGENT_UNVERIFIED"
  });
  assert.throws(() => createIsolatedBuilderWorkspaceProvider({
    agent: { ...agent, operations: REQUIRED_OPERATIONS.slice(1) },
    verifyIsolation: () => true
  }), { code: "N_RP_BUILDER_AGENT_CAPABILITY_MISSING" });
});

test("builder workspace provider exposes confined opaque workspaces and commits verified files", async () => {
  const { agent, calls, files } = makeAgent();
  const provider = createIsolatedBuilderWorkspaceProvider({
    agent, verifyIsolation: (_agent, evidence) => evidence.profile === "microvm"
  });
  const sink = createIsolatedArchiveSink({
    provider, verifyIsolation: (_provider, evidence) => evidence.profile === "microvm"
  });
  const staging = await sink.createStaging();
  assert.equal(staging.workspaceId, undefined);
  const writer = await sink.createFile(staging, "public/index.html");
  await writer.write(Buffer.from("agent-workspace"));
  await writer.commit({ bytes: 15, sha256: createHash("sha256").update("agent-workspace").digest("hex") });
  await sink.promote(staging);
  assert.equal(Buffer.concat(files.get("writer_1234567890")).toString(), "agent-workspace");
  assert.deepEqual(calls.map(item => item.request.operation), [
    "workspace.create", "workspace.file.open", "workspace.file.write",
    "workspace.file.commit", "workspace.promote"
  ]);
  const open = calls.find(item => item.request.operation === "workspace.file.open");
  assert.equal(open.request.payload.noFollow, true);
  assert.equal(open.request.payload.confined, true);
  assert.equal(open.request.payload.exclusive, true);
  assert.equal(JSON.stringify(calls).includes("/etc/"), false);
});

test("builder workspace provider rejects oversized chunks and malformed agent responses", async () => {
  const { agent } = makeAgent();
  const provider = createIsolatedBuilderWorkspaceProvider({
    agent, verifyIsolation: () => true, maxChunkBytes: 8
  });
  const workspace = await provider.createStaging();
  const writer = await provider.createFile(workspace, "index.html", {
    exclusive: true, noFollow: true, confined: true, mode: "write-new"
  });
  await assert.rejects(writer.write(Buffer.alloc(9)), {
    code: "N_RP_BUILDER_AGENT_CHUNK_LIMIT"
  });
  await writer.abort();
});

test("builder workspace provider propagates cancellation to the agent transport", async () => {
  const { agent, calls } = makeAgent();
  const provider = createIsolatedBuilderWorkspaceProvider({
    agent, verifyIsolation: () => true
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(provider.createStaging({ signal: controller.signal }), {
    code: "N_RP_BUILDER_AGENT_ABORTED"
  });
  assert.equal(calls.length, 0);
});

test("builder workspace provider rejects a late successful RPC response after cancellation", async () => {
  const { agent, calls } = makeAgent();
  let finishRequest;
  agent.request = request => {
    calls.push({ request });
    return new Promise(resolve => { finishRequest = resolve; });
  };
  const provider = createIsolatedBuilderWorkspaceProvider({ agent, verifyIsolation: () => true });
  const controller = new AbortController();
  const pending = provider.createStaging({ signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  finishRequest({ ok: true, data: { workspaceId: "workspace_1234567890" } });
  await assert.rejects(pending, { code: "N_RP_BUILDER_AGENT_ABORTED" });
});

test("builder workspace provider rejects file commit metadata that does not match streamed bytes", async () => {
  const { agent } = makeAgent();
  const provider = createIsolatedBuilderWorkspaceProvider({ agent, verifyIsolation: () => true });
  const workspace = await provider.createStaging();
  const writer = await provider.createFile(workspace, "index.html", {
    exclusive: true, noFollow: true, confined: true, mode: "write-new"
  });
  await writer.write(Buffer.from("actual-content"));
  await assert.rejects(writer.commit({ bytes: 14, sha256: "0".repeat(64) }), {
    code: "N_RP_BUILDER_AGENT_METADATA_INVALID"
  });
  await writer.abort();
});

test("builder workspace provider can retry a valid commit after rejecting mismatched metadata", async () => {
  const { agent, calls } = makeAgent();
  const provider = createIsolatedBuilderWorkspaceProvider({ agent, verifyIsolation: () => true });
  const workspace = await provider.createStaging();
  const writer = await provider.createFile(workspace, "index.html", {
    exclusive: true, noFollow: true, confined: true, mode: "write-new"
  });
  const content = Buffer.from("retry-safe-digest");
  await writer.write(content);
  await assert.rejects(writer.commit({ bytes: content.length, sha256: "0".repeat(64) }), {
    code: "N_RP_BUILDER_AGENT_METADATA_INVALID"
  });
  await writer.commit({
    bytes: content.length,
    sha256: createHash("sha256").update(content).digest("hex")
  });
  assert.equal(calls.filter(item => item.request.operation === "workspace.file.commit").length, 1);
});

test("builder workspace provider enforces a total file byte bound across chunks", async () => {
  const { agent } = makeAgent();
  const provider = createIsolatedBuilderWorkspaceProvider({
    agent, verifyIsolation: () => true, maxChunkBytes: 8, maxFileBytes: 10
  });
  const workspace = await provider.createStaging();
  const writer = await provider.createFile(workspace, "index.html", {
    exclusive: true, noFollow: true, confined: true, mode: "write-new"
  });
  await writer.write(Buffer.alloc(8));
  await assert.rejects(writer.write(Buffer.alloc(3)), {
    code: "N_RP_BUILDER_AGENT_FILE_LIMIT"
  });
  await writer.abort();
});


test("builder workspace provider serializes concurrent writes in invocation order", async () => {
  const { agent, calls, files } = makeAgent();
  const originalRequest = agent.request.bind(agent);
  let releaseFirst;
  let firstWriteStarted;
  const started = new Promise(resolve => { firstWriteStarted = resolve; });
  agent.request = async (request, options) => {
    if (request.operation === "workspace.file.write" && request.payload.bytesBase64 === Buffer.from("first").toString("base64")) {
      firstWriteStarted();
      await new Promise(resolve => { releaseFirst = resolve; });
    }
    return originalRequest(request, options);
  };
  const provider = createIsolatedBuilderWorkspaceProvider({ agent, verifyIsolation: () => true });
  const workspace = await provider.createStaging();
  const writer = await provider.createFile(workspace, "ordered.txt", {
    exclusive: true, noFollow: true, confined: true, mode: "write-new"
  });
  const first = writer.write(Buffer.from("first"));
  await started;
  const second = writer.write(Buffer.from("second"));
  const content = Buffer.from("firstsecond");
  const commit = writer.commit({
    bytes: content.length,
    sha256: createHash("sha256").update(content).digest("hex")
  });
  releaseFirst();
  await Promise.all([first, second, commit]);
  assert.equal(Buffer.concat(files.get("writer_1234567890")).toString(), "firstsecond");
  assert.deepEqual(calls.filter(item => item.request.operation === "workspace.file.write")
    .map(item => Buffer.from(item.request.payload.bytesBase64, "base64").toString()), ["first", "second"]);
});
