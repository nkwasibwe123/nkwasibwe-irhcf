"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createParallelWorkRuntime } = require("./hand-of-god-parallel-work-runtime");
const { createParallelWorkExecutor } = require("./hand-of-god-parallel-executor");

function fixture() {
  const runtime = createParallelWorkRuntime({ maxConcurrency: 4 });
  runtime.createPlan({ planId: "plan", title: "Parallel task", description: "Three independent work parts", createdBy: "owner", maxConcurrency: 2, parts: [
    { partId: "a", title: "A", instruction: "Do A", requiredOutputs: ["a"] },
    { partId: "b", title: "B", instruction: "Do B", requiredOutputs: ["b"] },
    { partId: "c", title: "C", instruction: "Do C", dependencies: ["a", "b"], requiredOutputs: ["c"] }
  ] });
  const grants = new Map();
  for (const workerId of ["worker-1", "worker-2"]) {
    for (const partId of ["a", "b", "c"]) {
      const grantId = workerId + "-" + partId;
      grants.set(grantId, { requesterId: workerId, resource: "plan", actions: ["run_authorized_test"], scopes: ["selected_project"], targetIds: [partId] });
    }
  }
  const consentRuntime = {
    authorize(input) {
      const grant = grants.get(input.grantId);
      const allowed = !!grant && grant.requesterId === input.requesterId && grant.resource === input.resource &&
        grant.actions.includes(input.action) && grant.scopes.includes(input.scope) && grant.targetIds.includes(input.targetId);
      return { allowed, grantId:allowed ? input.grantId : null, reason: "scope_mismatch" };
    }
  };
  return { runtime, consentRuntime };
}

test("runs bounded parallel waves, checks consent, independently verifies and merges", async () => {
  const { runtime, consentRuntime } = fixture();
  let active = 0, peak = 0, receivedTaskId = null, receivedScope = null;
  const executor = createParallelWorkExecutor({
    runtime, consentRuntime, mergeActorId: "owner",
    grantIdForPart: (part, workerId) => workerId + "-" + part.partId,
    workerAdapter: { async runPart({ part, taskId, authorization }) {
      receivedTaskId = taskId;
      active++; peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
      return { output: { [part.partId]: "done" }, evidenceRef: "artifact://" + part.partId, grantId:authorization.grantId };
    }},
    verifierAdapter: { async verifyPart({ part }) { return { accepted: true, verifierId: "reviewer-" + part.partId, reason: "Evidence checked" }; }}
  });
  const result = await executor.runPlan("plan", ["worker-1", "worker-2"], "collaboration-task-9");
  assert.equal(peak, 2);
  assert.equal(receivedTaskId, "collaboration-task-9");
  assert.equal(result.partCount, 3);
  assert.deepEqual(result.outputs, { a: "done", b: "done", c: "done" });
});

test("fails closed when per-part owner consent is absent", async () => {
  const { runtime, consentRuntime } = fixture();
  const executor = createParallelWorkExecutor({
    runtime, consentRuntime, mergeActorId: "owner",
    grantIdForPart: () => "missing-grant",
    workerAdapter: { async runPart() { throw new Error("must not run"); }},
    verifierAdapter: { async verifyPart() { return { accepted: true, verifierId: "reviewer", reason: "ok" }; }}
  });
  await assert.rejects(executor.runPlan("plan", ["worker-1"]), /Owner consent denied/);
});

test("rejects invalid worker pool and malformed verifier response", async () => {
  const { runtime, consentRuntime } = fixture();
  const executor = createParallelWorkExecutor({
    runtime, consentRuntime, mergeActorId: "owner",
    grantIdForPart: (part, workerId) => workerId + "-" + part.partId,
    workerAdapter: { async runPart({ part, authorization }) { return { output: { [part.partId]: true }, evidenceRef: "evidence://" + part.partId, grantId:authorization.grantId }; }},
    verifierAdapter: { async verifyPart() { return { accepted: true }; }}
  });
  await assert.rejects(executor.runPlan("plan", ["worker-1", "worker-1"]), /unique/);
  await assert.rejects(executor.runPlan("plan", ["worker-1"]), /invalid decision/);
});
