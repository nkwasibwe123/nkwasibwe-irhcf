"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { createSoftwareFactoryRepositoryAdapter } = require("./software-factory-repository-adapter");
const {
  extractSoftwareFactoryPatch,
  validatePatchShape,
  createSoftwareFactoryCandidateService
} = require("./software-factory-candidate-service");

function hash(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-factory-candidate-"));
  const candidates = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-factory-stage-"));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(candidates, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(root, "backend", "core"), { recursive: true });
  const original = "module.exports = 1;\n";
  await fs.writeFile(path.join(root, "backend", "core", "sample.js"), original);
  const adapter = createSoftwareFactoryRepositoryAdapter({ repositoryRoot: root, candidateRoot: candidates });
  return { root, candidates, adapter, original };
}

function manifest(original, changes = []) {
  return {
    schemaVersion: 1,
    baseFiles: [{ path: "backend/core/sample.js", sha256: hash(original) }],
    changes: changes.length ? changes : [{
      path: "backend/core/sample.js",
      expectedSha256: hash(original),
      content: "module.exports = 2;\n"
    }]
  };
}

test("extracts only an explicitly named structured patch block", () => {
  const patch = manifest("module.exports = 1;\n");
  const text = "Summary\n\`\`\`json filename=\"software-factory-patch.json\"\n" +
    JSON.stringify(patch) + "\n\`\`\`";
  assert.deepEqual(extractSoftwareFactoryPatch({ response: text }), patch);
  assert.equal(extractSoftwareFactoryPatch({ response: "Here is a vague code suggestion." }), null);
});

test("validates hashes, source roots, duplicate paths and complete contents", () => {
  const patch = manifest("x");
  assert.equal(validatePatchShape(patch).changes.length, 1);
  assert.throws(() => validatePatchShape({ ...patch, changes: [patch.changes[0], patch.changes[0]] }), error => error.code === "SF_PATCH_DUPLICATE_PATH");
  assert.throws(() => validatePatchShape({ ...patch, changes: [{ ...patch.changes[0], path: "../escape.js" }] }));
  assert.throws(() => validatePatchShape({ ...patch, baseFiles: [{ path: "backend/core/sample.js" }] }), error => error.code === "SF_PATCH_BASE_HASH_REQUIRED");
  assert.throws(() => validatePatchShape({ ...patch, changes: [{ path: "backend/core/new.js", expectedSha256: null }] }), error => error.code === "SF_PATCH_CONTENT_REQUIRED");
});

test("stages a hash-bound patch in isolation and returns a durable review artifact", async t => {
  const { root, candidates, adapter, original } = await fixture(t);
  const service = createSoftwareFactoryCandidateService({ repositoryAdapter: adapter });
  const result = await service.prepare({
    taskId: 42,
    metadata: { source: "irhcf_software_factory_request" },
    result: { softwareFactoryPatch: manifest(original, [
      { path: "backend/core/sample.js", expectedSha256: hash(original), content: "module.exports = 2;\n" },
      { path: "backend/core/new.js", expectedSha256: null, content: "module.exports = 3;\n" }
    ]) }
  });
  assert.equal(result.status, "staged_for_review");
  assert.equal(result.productionRepositoryModified, false);
  assert.equal(result.sandboxExecuted, false);
  assert.equal(result.testsExecuted, false);
  assert.equal(result.changedFileCount, 2);
  assert.match(result.artifact.content, /backend\/core\/new.js/);
  assert.equal(await fs.readFile(path.join(root, "backend/core/sample.js"), "utf8"), original);
  assert.ok((await fs.readdir(candidates)).length === 1);
});

test("rejects stale source fingerprints and does not modify repository", async t => {
  const { root, adapter, original } = await fixture(t);
  const service = createSoftwareFactoryCandidateService({ repositoryAdapter: adapter });
  await fs.writeFile(path.join(root, "backend/core/sample.js"), "changed elsewhere");
  const result = await service.prepare({
    taskId: 43,
    metadata: { workspace: "build" },
    result: { softwareFactoryPatch: manifest(original) }
  });
  assert.equal(result.status, "rejected");
  assert.equal(result.code, "SF_PATCH_STALE_BASE");
  assert.equal(await fs.readFile(path.join(root, "backend/core/sample.js"), "utf8"), "changed elsewhere");
});

test("does not stage missing manifests or unrelated tasks", async t => {
  const { adapter } = await fixture(t);
  const service = createSoftwareFactoryCandidateService({ repositoryAdapter: adapter });
  assert.equal(await service.prepare({ taskId: 1, metadata: { source: "chat" }, result: {} }), null);
  const missing = await service.prepare({ taskId: 2, metadata: { workspace: "build" }, result: { response: "No patch manifest" } });
  assert.equal(missing.status, "not_provided");
});

test("rejects oversized candidate manifests before staging", async t => {
  const { adapter, original, candidates } = await fixture(t);
  const service = createSoftwareFactoryCandidateService({ repositoryAdapter: adapter });
  const result = await service.prepare({
    taskId: 44,
    metadata: { workspace: "build" },
    result: { softwareFactoryPatch: manifest(original, [{
      path: "backend/core/sample.js",
      expectedSha256: hash(original),
      content: "x".repeat(490000)
    }]) }
  });
  assert.equal(result.status, "rejected");
  assert.equal(result.code, "SF_PATCH_ARTIFACT_TOO_LARGE");
  assert.equal((await fs.readdir(candidates)).length, 0);
});


test("never stages a patch from a failed AI execution envelope", async t => {
  const { adapter, original, candidates } = await fixture(t);
  const service = createSoftwareFactoryCandidateService({ repositoryAdapter: adapter });
  const result = await service.prepare({
    taskId: 45,
    metadata: { source: "irhcf_software_factory_request" },
    result: { success: false, softwareFactoryPatch: manifest(original) }
  });
  assert.equal(result.status, "rejected");
  assert.equal(result.code, "SF_PATCH_AI_RESULT_FAILED");
  assert.equal((await fs.readdir(candidates)).length, 0);
});


test("does not stage cancelled tasks and discards a workspace if cancellation arrives during staging", async t => {
  const { adapter, original, candidates } = await fixture(t);
  const service = createSoftwareFactoryCandidateService({ repositoryAdapter: adapter });
  const before = new AbortController();
  before.abort();
  const skipped = await service.prepare({
    taskId: 46,
    metadata: { workspace: "build" },
    result: { softwareFactoryPatch: manifest(original) },
    signal: before.signal
  });
  assert.equal(skipped.status, "cancelled");
  assert.equal((await fs.readdir(candidates)).length, 0);

  const during = new AbortController();
  const adapterWithAbort = {
    stageCandidatePatch: async args => {
      const staged = await adapter.stageCandidatePatch(args);
      during.abort();
      return staged;
    },
    discardCandidate: id => adapter.discardCandidate(id)
  };
  const cancellingService = createSoftwareFactoryCandidateService({ repositoryAdapter: adapterWithAbort });
  const discarded = await cancellingService.prepare({
    taskId: 47,
    metadata: { workspace: "build" },
    result: { softwareFactoryPatch: manifest(original) },
    signal: during.signal
  });
  assert.equal(discarded.status, "cancelled");
  assert.equal((await fs.readdir(candidates)).length, 0);
});


test("candidate service can discard its temporary workspace after durable artifact storage", async t => {
  const { adapter, original, candidates } = await fixture(t);
  const service = createSoftwareFactoryCandidateService({ repositoryAdapter: adapter });
  const result = await service.prepare({
    taskId: 48,
    metadata: { workspace: "build" },
    result: { softwareFactoryPatch: manifest(original) }
  });
  assert.equal(result.status, "staged_for_review");
  assert.equal((await fs.readdir(candidates)).length, 1);
  assert.equal(await service.discard(result.candidateId), true);
  assert.equal((await fs.readdir(candidates)).length, 0);
});


test("runs only fixed recognized test commands and requires attested isolation", async t => {
  const { adapter, original } = await fixture(t);
  const calls = [];
  const service = createSoftwareFactoryCandidateService({
    repositoryAdapter: adapter,
    sandboxEnv: { IRHCF_SANDBOX_EXECUTION_ENABLED: "true", IRHCF_SANDBOX_ZERO_COST_CONFIRMED: "true" },
    sandboxRunner: async input => {
      calls.push(input);
      return {
        passed: true, exitCode: 0, durationMs: 12, isolation: "hardened_container",
        runnerId: "runner-test-1", stdout: "tests passed", stderr: "",
        verification: { attestationVerifiedByClient: true, attestationProtocol: "hmac-sha256-v1" }
      };
    }
  });
  const patch = manifest(original, [
    { path: "backend/core/sample.js", expectedSha256: hash(original), content: "module.exports = 2;" },
    { path: "backend/core/sample.test.js", expectedSha256: null, content: "const assert = require('node:assert');" }
  ]);
  const candidate = await service.prepare({ taskId: 49, metadata: { workspace: "build" }, result: { softwareFactoryPatch: patch } });
  const validation = await service.validate(candidate);
  assert.equal(validation.status, "passed");
  assert.equal(validation.testsExecuted, true);
  assert.deepEqual(calls.map(call => call.command), ["node --test"]);
  assert.equal(calls[0].timeoutMs, 120000);
  await service.discard(candidate.candidateId);
});

test("never claims tests passed when no zero-cost runner or no test files are available", async t => {
  const { adapter, original } = await fixture(t);
  const noRunner = createSoftwareFactoryCandidateService({ repositoryAdapter: adapter });
  const candidate = await noRunner.prepare({
    taskId: 50, metadata: { workspace: "build" },
    result: { softwareFactoryPatch: manifest(original, [
      { path: "backend/core/sample.js", expectedSha256: hash(original), content: "module.exports = 2;" },
      { path: "backend/core/sample.test.js", expectedSha256: null, content: "require('node:assert');" }
    ]) }
  });
  const blocked = await noRunner.validate(candidate);
  assert.equal(blocked.status, "static_checks_passed_sandbox_blocked");
  assert.equal(blocked.staticChecksExecuted, true);
  assert.equal(blocked.testsExecuted, false);
  assert.ok(blocked.syntaxChecked.includes("backend/core/sample.js"));
  await noRunner.discard(candidate.candidateId);

  const withRunner = createSoftwareFactoryCandidateService({
    repositoryAdapter: adapter,
    sandboxEnv: { IRHCF_SANDBOX_EXECUTION_ENABLED: "true", IRHCF_SANDBOX_ZERO_COST_CONFIRMED: "true" },
    sandboxRunner: async () => { throw new Error("must not run without test files"); }
  });
  const noTestsCandidate = await withRunner.prepare({ taskId: 51, metadata: { workspace: "build" }, result: { softwareFactoryPatch: manifest(original) } });
  const skipped = await withRunner.validate(noTestsCandidate);
  assert.equal(skipped.status, "not_run");
  assert.equal(skipped.testsExecuted, false);
  await withRunner.discard(noTestsCandidate.candidateId);
});

test("rejects an unattested sandbox result even when it claims success", async t => {
  const { adapter, original } = await fixture(t);
  const service = createSoftwareFactoryCandidateService({
    repositoryAdapter: adapter,
    sandboxEnv: { IRHCF_SANDBOX_EXECUTION_ENABLED: "true", IRHCF_SANDBOX_ZERO_COST_CONFIRMED: "true" },
    sandboxRunner: async () => ({ passed: true, exitCode: 0, isolation: "hardened_container", runnerId: "fake" })
  });
  const candidate = await service.prepare({
    taskId: 52, metadata: { workspace: "build" },
    result: { softwareFactoryPatch: manifest(original, [
      { path: "backend/core/sample.test.js", expectedSha256: null, content: "require('node:assert');" }
    ]) }
  });
  const validation = await service.validate(candidate);
  assert.equal(validation.status, "blocked");
  assert.equal(validation.code, "SF_SANDBOX_EVIDENCE_UNTRUSTED");
  await service.discard(candidate.candidateId);
});

test("reports failed isolated tests without treating the candidate as verified", async t => {
  const { adapter, original } = await fixture(t);
  const service = createSoftwareFactoryCandidateService({
    repositoryAdapter: adapter,
    sandboxEnv: { IRHCF_SANDBOX_EXECUTION_ENABLED: "true", IRHCF_SANDBOX_ZERO_COST_CONFIRMED: "true" },
    sandboxRunner: async () => ({
      passed: false, exitCode: 1, isolation: "hardened_container", runnerId: "runner-fail",
      verification: { attestationVerifiedByClient: true, attestationProtocol: "hmac-sha256-v1" },
      stderr: "Assertion failed"
    })
  });
  const candidate = await service.prepare({
    taskId: 53, metadata: { workspace: "build" },
    result: { softwareFactoryPatch: manifest(original, [
      { path: "backend/core/sample.test.js", expectedSha256: null, content: "require('node:assert');" }
    ]) }
  });
  const validation = await service.validate(candidate);
  assert.equal(validation.status, "failed");
  assert.equal(validation.code, "SF_SANDBOX_TESTS_FAILED");
  assert.equal(validation.testsExecuted, true);
  await service.discard(candidate.candidateId);
});


test("static candidate validation parses JavaScript without executing candidate code", async t => {
  const { adapter, original, candidates } = await fixture(t);
  const service = createSoftwareFactoryCandidateService({ repositoryAdapter: adapter });
  const candidate = await service.prepare({
    taskId: 54, metadata: { workspace: "build" },
    result: { softwareFactoryPatch: manifest(original, [
      { path: "backend/core/sample.js", expectedSha256: hash(original), content: "process.exit(77);" }
    ]) }
  });
  const validation = await service.validate(candidate);
  assert.equal(validation.status, "not_run");
  assert.equal(validation.staticChecksExecuted, true);
  assert.equal(validation.testsExecuted, false);
  assert.ok(validation.syntaxChecked.includes("backend/core/sample.js"));
  await service.discard(candidate.candidateId);
  assert.equal((await fs.readdir(candidates)).length, 0);
});

test("static candidate validation rejects JavaScript syntax errors", async t => {
  const { adapter, original } = await fixture(t);
  const service = createSoftwareFactoryCandidateService({ repositoryAdapter: adapter });
  const candidate = await service.prepare({
    taskId: 55, metadata: { workspace: "build" },
    result: { softwareFactoryPatch: manifest(original, [
      { path: "backend/core/sample.js", expectedSha256: hash(original), content: "function broken( {" }
    ]) }
  });
  const validation = await service.validate(candidate);
  assert.equal(validation.status, "static_failed");
  assert.equal(validation.testsExecuted, false);
  assert.match(validation.reason, /SyntaxError|Unexpected token|missing/);
  await service.discard(candidate.candidateId);
});
