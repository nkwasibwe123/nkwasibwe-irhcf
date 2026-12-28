"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createParallelWorkRuntime } = require("./hand-of-god-parallel-work-runtime");

function setup() {
  let tick = 0;
  return createParallelWorkRuntime({ maxConcurrency: 128, maxParts: 256, now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString() });
}
function parts(count = 3) {
  return Array.from({ length: count }, (_, i) => ({
    partId: "part-" + i, title: "Part " + i, instruction: "Complete isolated section " + i,
    dependencies: i === 2 ? ["part-0", "part-1"] : [], requiredOutputs: ["result_" + i]
  }));
}

test("splits one task into 120 independent logical workspaces and claims in parallel", () => {
  const runtime = setup();
  runtime.createPlan({ planId: "big", title: "Large task", description: "Parallel decomposition", createdBy: "owner", maxConcurrency: 120, parts: parts(120).map((part) => ({ ...part, dependencies: [] })) });
  const claimed = runtime.claimReady("big", "worker-pool", 120);
  assert.equal(claimed.length, 120);
  assert.equal(runtime.getSnapshot("big").activeCount, 120);
  assert.equal(runtime.getSnapshot("big").executionEnabled, false);
});

test("respects dependencies and releases next wave only after verified acceptance", () => {
  const runtime = setup();
  runtime.createPlan({ planId: "dag", title: "DAG", description: "Dependency plan", createdBy: "owner", maxConcurrency: 3, parts: parts() });
  const wave = runtime.claimReady("dag", "pool", 3);
  assert.deepEqual(wave.map((p) => p.partId), ["part-0", "part-1"]);
  for (const part of wave) {
    runtime.submitResult("dag", part.partId, "pool", { ["result_" + part.partId.split("-")[1]]: "ok" }, "evidence://" + part.partId);
    runtime.verifyResult("dag", part.partId, "independent-reviewer", true, "Checked output");
  }
  assert.deepEqual(runtime.claimReady("dag", "pool", 3).map((p) => p.partId), ["part-2"]);
});

test("requires assigned worker, evidence and independent verifier before merging", () => {
  const runtime = setup();
  runtime.createPlan({ planId: "merge", title: "Merge", description: "Verified output", createdBy: "owner", parts: parts(2) });
  runtime.claimReady("merge", "worker-a", 2);
  assert.throws(() => runtime.submitResult("merge", "part-0", "worker-b", { result_0: 1 }, "evidence://0"), /assigned worker/);
  for (let i = 0; i < 2; i++) {
    runtime.submitResult("merge", "part-" + i, "worker-a", { ["result_" + i]: i }, "evidence://" + i);
    assert.throws(() => runtime.verifyResult("merge", "part-" + i, "worker-a", true, "self review"), /independently/);
    runtime.verifyResult("merge", "part-" + i, "reviewer-" + i, true, "Verified");
  }
  const result = runtime.merge("merge", "owner");
  assert.equal(result.partCount, 2);
  assert.deepEqual(result.outputs, { result_0: 0, result_1: 1 });
  assert.equal(runtime.getSnapshot("merge").state, "completed");
});

test("preserves bounded department and capability requirements on each work part", () => {
  const runtime = setup();
  const plan = runtime.createPlan({ planId: "typed", title: "Typed plan", description: "Department-scoped work", createdBy: "owner", parts: [
    { partId: "research", title: "Research", instruction: "Evaluate sources", departmentId: "intelligence_research", requiredCapabilities: ["research", "source_evaluation"] }
  ] });
  assert.equal(plan.parts[0].departmentId, "intelligence_research");
  assert.deepEqual(plan.parts[0].requiredCapabilities, ["research", "source_evaluation"]);
  assert.throws(() => runtime.createPlan({ planId: "bad-cap", title: "Bad", description: "Bad capability", createdBy: "owner", parts: [
    { partId: "x", title: "X", instruction: "X", departmentId: "research", requiredCapabilities: ["bad capability"] }
  ] }), /Invalid required capability/);
});

test("rejects cycles, oversized plans, unsafe concurrency and conflicting output keys", () => {
  const runtime = setup();
  assert.throws(() => runtime.createPlan({ planId: "cycle", title: "Cycle", description: "Bad graph", createdBy: "owner", parts: [
    { partId: "a", title: "A", instruction: "A", dependencies: ["b"] },
    { partId: "b", title: "B", instruction: "B", dependencies: ["a"] }
  ] }), /cycle/);
  assert.throws(() => runtime.createPlan({ planId: "limit", title: "Limit", description: "Limit", createdBy: "owner", maxConcurrency: 129, parts: parts(1) }), /safe limit/);
  runtime.createPlan({ planId: "conflict", title: "Conflict", description: "Conflict", createdBy: "owner", parts: [
    { partId: "x", title: "X", instruction: "X" }, { partId: "y", title: "Y", instruction: "Y" }
  ] });
  runtime.claimReady("conflict", "worker", 2);
  for (const id of ["x", "y"]) {
    runtime.submitResult("conflict", id, "worker", { shared: id }, "evidence://" + id);
    runtime.verifyResult("conflict", id, "reviewer-" + id, true, "OK");
  }
  assert.throws(() => runtime.merge("conflict", "owner"), /Merge conflict/);
});


test("exports and restores a versioned plan snapshot with worker progress and audit history", () => {
  const original = setup();
  original.createPlan({ planId: "persist", title: "Persist me", description: "Round trip", createdBy: "owner", parts: [
    { partId: "a", title: "A", instruction: "First", requiredOutputs: ["answer"] },
    { partId: "b", title: "B", instruction: "Second", dependencies: ["a"] }
  ] });
  original.claimReady("persist", "worker-a", 1);
  original.submitResult("persist", "a", "worker-a", { answer: "done" }, "evidence://a");
  const dto = original.exportPlanState("persist");
  assert.equal(dto.schemaVersion, 1);
  assert.equal(dto.aggregateType, "parallel_plan");
  const restored = setup();
  const snapshot = restored.restorePlanState(dto);
  assert.equal(snapshot.state, "running");
  assert.equal(snapshot.parts[0].state, "submitted");
  assert.equal(snapshot.parts[0].evidenceRef, "evidence://a");
  assert.equal(restored.getAuditLog("persist").length, original.getAuditLog("persist").length);
  restored.verifyResult("persist", "a", "reviewer-a", true, "Verified");
  assert.deepEqual(restored.claimReady("persist", "worker-b", 1).map((part) => part.partId), ["b"]);
});

test("restores a completed plan and retains its verified merged result", () => {
  const original = setup();
  original.createPlan({ planId: "finished", title: "Finished", description: "Complete", createdBy: "owner", parts: [
    { partId: "only", title: "Only", instruction: "Finish" }
  ] });
  original.claimReady("finished", "worker", 1);
  original.submitResult("finished", "only", "worker", { result: 42 }, "evidence://done");
  original.verifyResult("finished", "only", "reviewer", true, "Verified");
  original.merge("finished", "owner");
  const restored = setup();
  const snapshot = restored.restorePlanState(original.exportPlanState("finished"));
  assert.equal(snapshot.state, "completed");
  assert.deepEqual(snapshot.mergedResult.outputs, { result: 42 });
  assert.throws(() => restored.claimReady("finished", "worker-2", 1), /not accepting workers/);
});

test("rejects invalid snapshot schema, dependency cycles and missing independent verification", () => {
  const original = setup();
  original.createPlan({ planId: "invalid-source", title: "Source", description: "Source", createdBy: "owner", parts: [
    { partId: "a", title: "A", instruction: "A" }
  ] });
  const valid = original.exportPlanState("invalid-source");
  const wrongVersion = structuredClone(valid);
  wrongVersion.schemaVersion = 2;
  assert.throws(() => setup().restorePlanState(wrongVersion), /Unsupported/);
  const cycle = structuredClone(valid);
  cycle.plan.parts[0].dependencies = ["a"];
  assert.throws(() => setup().restorePlanState(cycle), /dependency|cycle/);
  const forgedAccepted = structuredClone(valid);
  forgedAccepted.plan.parts[0].state = "accepted";
  forgedAccepted.plan.parts[0].workerId = "worker";
  forgedAccepted.plan.parts[0].output = { result: "x" };
  forgedAccepted.plan.parts[0].evidenceRef = "evidence://x";
  forgedAccepted.plan.parts[0].verifierId = "worker";
  forgedAccepted.plan.parts[0].reviewReason = "forged";
  assert.throws(() => setup().restorePlanState(forgedAccepted), /independent verifier/);
});

test("does not overwrite an existing plan during restore", () => {
  const original = setup();
  original.createPlan({ planId: "duplicate", title: "Duplicate", description: "Duplicate", createdBy: "owner", parts: [
    { partId: "a", title: "A", instruction: "A" }
  ] });
  const dto = original.exportPlanState("duplicate");
  const target = setup();
  target.createPlan({ planId: "duplicate", title: "Existing", description: "Existing", createdBy: "owner", parts: [
    { partId: "b", title: "B", instruction: "B" }
  ] });
  assert.throws(() => target.restorePlanState(dto), /already exists/);
  assert.equal(target.getSnapshot("duplicate").parts[0].partId, "b");
});
