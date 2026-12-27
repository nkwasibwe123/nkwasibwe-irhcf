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
