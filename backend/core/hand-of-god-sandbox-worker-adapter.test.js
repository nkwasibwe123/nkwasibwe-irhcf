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
      return { passed: true, exitCode: 0, stdout: "ok", stderr: "", durationMs: 15, isolation: "hardened_container", runnerId: "run-123" };
    }
  });
  const result = await adapter.runPart(input);
  assert.equal(prepared, 1);
  assert.equal(executed, 1);
  assert.equal(result.output.passed, true);
  assert.equal(result.evidenceRef, "sandbox-runner:run-123");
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
    async runCommand() { return result; }
  });
  await assert.rejects(make({ passed: false, exitCode: 1, stderr: "test failed" }).runPart(input), /did not pass/);
  await assert.rejects(make({ passed: true, exitCode: 0, isolation: "unverified", runnerId: "run-1" }).runPart(input), /isolation was not reported/);
  await assert.rejects(make({ passed: true, exitCode: 0, isolation: "hardened_container", runnerId: "" }).runPart(input), /traceable run identifier/);
});

test("persists sandbox output through the configured execution evidence repository",async()=>{
 let recorded=null;
 const adapter=createSandboxWorkerAdapter({
  async prepareSandboxJob(){return {files:[{name:"test.js",content:"ok"}],command:"node --test"};},
  async runCommand(){return {passed:true,exitCode:0,stdout:"ok",stderr:"",durationMs:9,isolation:"hardened_container",runnerId:"123e4567-e89b-12d3-a456-426614174000"};},
  evidenceRepository:{async recordSandboxResult(value){recorded=value;return {evidence_ref:"sandbox-runner:"+value.runnerId};}}
 });
 const result=await adapter.runPart(input);
 assert.equal(recorded.taskId,"plan-1");
 assert.equal(recorded.partId,"part-1");
 assert.equal(recorded.workerId,"agent-1");
 assert.equal(recorded.grantId,"grant-1");
 assert.equal(result.evidenceRef,"sandbox-runner:123e4567-e89b-12d3-a456-426614174000");
});
