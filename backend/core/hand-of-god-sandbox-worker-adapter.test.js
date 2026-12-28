"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createSandboxWorkerAdapter } = require("./hand-of-god-sandbox-worker-adapter");

const input = {
  planId: "plan-1",
  workerId: "agent-1",
  part: { partId: "part-1", instruction: "Build the isolated test target" },
  authorization: { allowed: true, grantId: "grant-1" }
};

test("prepares and runs a bounded isolated job and returns traceable evidence", async () => {
  let prepared = 0, executed = 0;
  const adapter = createSandboxWorkerAdapter({
    async prepareSandboxJob(value) {
      prepared++;
      assert.equal(value.authorization.grantId, "grant-1");
      return { files: [{ name: "index.test.js", content: "test('ok',()=>{})" }], command: "node --test", timeoutMs: 5000 };
    },
    async runCommand(job) {
      executed++;
      assert.equal(job.command, "node --test");
      return { passed: true, exitCode: 0, stdout: "ok", stderr: "", durationMs: 15, isolation: "hardened_container", runnerId: "run-123", verification: { attestationVerifiedByClient: true, attestationProtocol: "hmac-sha256-v2" } };
    },
    evidenceRepository: { async recordSandboxResult(value) { return { evidence_ref: "sandbox-runner:" + value.runnerId }; } }
  });
  const result = await adapter.runPart(input);
  assert.equal(prepared, 1);
  assert.equal(executed, 1);
  assert.equal(result.output.passed, true);
  assert.equal(result.evidenceRef, "sandbox-runner:run-123");
});

test("routes HAND OF GOD work through the shared bounded orchestrator and persists verified evidence", async () => {
  const calls = [];
  let recorded = null;
  const adapter = createSandboxWorkerAdapter({
    async prepareSandboxJob() {
      return { files: [{ name: "index.test.js", content: "test('ok',()=>{})" }], command: "node --test", timeoutMs: 5000 };
    },
    sandboxOrchestrator: {
      async run(input) {
        calls.push(input);
        return {
          status: "passed", exitCode: 0, timedOut: false,
          isolation: "microvm", runnerId: "orchestrated-run-1",
          attestationVerified: true, stdout: "ok", stderr: "", durationMs: 21
        };
      }
    },
    evidenceRepository: {
      async recordSandboxResult(value) {
        recorded = value;
        return { evidence_ref: "sandbox-runner:" + value.runnerId };
      }
    }
  });
  const result = await adapter.runPart(input);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].profile, "node_tests");
  assert.equal(calls[0].timeoutMs, 5000);
  assert.equal(recorded.runnerId, "orchestrated-run-1");
  assert.equal(recorded.taskId, "plan-1");
  assert.equal(result.evidenceRef, "sandbox-runner:orchestrated-run-1");
});

test("does not persist HAND OF GOD evidence when the shared orchestrator blocks execution", async () => {
  let recorded = false;
  const adapter = createSandboxWorkerAdapter({
    async prepareSandboxJob() {
      return { files: [{ name: "index.test.js", content: "test('ok',()=>{})" }], command: "node --test" };
    },
    sandboxOrchestrator: {
      async run() {
        return {
          status: "blocked", code: "SANDBOX_ZERO_SPEND_DISABLED",
          reason: "Zero-cost execution gate is closed.",
          sandboxExecuted: false, testsExecuted: false
        };
      }
    },
    evidenceRepository: {
      async recordSandboxResult() { recorded = true; return { evidence_ref: "should-not-exist" }; }
    }
  });
  await assert.rejects(adapter.runPart(input), { code: "SANDBOX_ZERO_SPEND_DISABLED" });
  assert.equal(recorded, false);
});

test("refuses execution when durable evidence storage is unavailable", async () => {
  let executed = false;
  const adapter = createSandboxWorkerAdapter({
    async prepareSandboxJob() { return { files: [{ name: "test.js", content: "ok" }], command: "node --test" }; },
    async runCommand() { executed = true; throw new Error("must not execute"); }
  });
  await assert.rejects(adapter.runPart(input), { code: "HAND_OF_GOD_EVIDENCE_REPOSITORY_UNAVAILABLE" });
  assert.equal(executed, false);
});

test("refuses dispatch without explicit owner-consent authorization", async () => {
  let prepared = false;
  const adapter = createSandboxWorkerAdapter({
    async prepareSandboxJob() { prepared = true; return {}; },
    async runCommand() { throw new Error("must not execute"); }
  });
  await assert.rejects(adapter.runPart({ ...input, authorization: { allowed: false } }), /owner-consent/);
  assert.equal(prepared, false);
});

test("rejects failed, unverified-isolation or untraceable sandbox results", async () => {
  const job = async () => ({ files: [{ name: "test.js", content: "test('ok',()=>{})" }], command: "node --test" });
  const make = (result) => createSandboxWorkerAdapter({
    prepareSandboxJob: job,
    async runCommand() { return result; },
    evidenceRepository: { async recordSandboxResult(value) { return { evidence_ref: "sandbox-runner:" + value.runnerId }; } }
  });
  await assert.rejects(make({ passed: false, exitCode: 1, stderr: "test failed" }).runPart(input), /did not pass/);
  await assert.rejects(make({ passed: true, exitCode: 0, isolation: "unverified", runnerId: "run-1", verification: { attestationVerifiedByClient: true, attestationProtocol: "hmac-sha256-v2" } }).runPart(input), /isolation was not reported/);
  await assert.rejects(make({ passed: true, exitCode: 0, isolation: "hardened_container", runnerId: "", verification: { attestationVerifiedByClient: true, attestationProtocol: "hmac-sha256-v2" } }).runPart(input), /traceable run identifier/);
});

test("persists sandbox output through the configured execution evidence repository",async()=>{
 let recorded=null;
 const adapter=createSandboxWorkerAdapter({
  async prepareSandboxJob(){return {files:[{name:"test.js",content:"ok"}],command:"node --test"};},
  async runCommand(){return {passed:true,exitCode:0,stdout:"ok",stderr:"",durationMs:9,isolation:"hardened_container",runnerId:"123e4567-e89b-12d3-a456-426614174000",verification:{attestationVerifiedByClient:true,attestationProtocol:"hmac-sha256-v2"}};},
  evidenceRepository:{async recordSandboxResult(value){recorded=value;return {evidence_ref:"sandbox-runner:"+value.runnerId};}}
 });
 const result=await adapter.runPart(input);
 assert.equal(recorded.taskId,"plan-1");
 assert.equal(recorded.partId,"part-1");
 assert.equal(recorded.workerId,"agent-1");
 assert.equal(recorded.grantId,"grant-1");
 assert.equal(result.evidenceRef,"sandbox-runner:123e4567-e89b-12d3-a456-426614174000");
});

test("revalidates custom planner output before invoking even an injected runner", async () => {
  let executed = false;
  const adapter = createSandboxWorkerAdapter({
    async prepareSandboxJob() {
      return { files: [{ name: "test.js", content: "ok" }], command: "sh -c id" };
    },
    async runCommand() { executed = true; throw new Error("must not run"); }
  });
  await assert.rejects(adapter.runPart(input), { code: "SANDBOX_COMMAND_NOT_ALLOWED" });
  assert.equal(executed, false);
});

test("rejects extra manifest fields, path traversal and invalid timeouts before execution", async () => {
  let executed = false;
  const make = prepareSandboxJob => createSandboxWorkerAdapter({
    prepareSandboxJob,
    async runCommand() { executed = true; throw new Error("must not run"); }
  });
  await assert.rejects(make(async () => ({
    files: [{ name: "test.js", content: "ok" }], command: "node --test", env: { SECRET: "x" }
  })).runPart(input), /unsupported job fields/);
  await assert.rejects(make(async () => ({
    files: [{ name: "../escape.js", content: "ok" }], command: "node --test"
  })).runPart(input), /Unsafe sandbox file name/);
  await assert.rejects(make(async () => ({
    files: [{ name: "test.js", content: "ok" }], command: "node --test", timeoutMs: 999999
  })).runPart(input), /timeout/i);
  assert.equal(executed, false);
});


test("rejects unsigned runner claims before persisting execution evidence", async () => {
  let recorded = false;
  const adapter = createSandboxWorkerAdapter({
    async prepareSandboxJob() {
      return { files: [{ name: "test.js", content: "ok" }], command: "node --test" };
    },
    async runCommand() {
      return { passed: true, exitCode: 0, isolation: "microvm", runnerId: "forged-runner-id" };
    },
    evidenceRepository: {
      async recordSandboxResult() { recorded = true; return { evidence_ref: "sandbox-runner:forged-runner-id" }; }
    }
  });
  await assert.rejects(adapter.runPart(input), /verified cryptographic attestation/);
  assert.equal(recorded, false);
});
