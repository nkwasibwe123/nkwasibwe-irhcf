"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createProjectLifecycleRunner, validatePlan } = require("./project-lifecycle-runner");

function plan(phases = ["DISCOVER", "BUILD", "TEST", "DEPLOY", "DELIVER"]) {
  return { projectId: "p-test", phases: phases.map((phase, order) => ({ phase, order: order + 1 })) };
}

test("lifecycle runs phases in order and records checkpoints", async () => {
  const calls = [];
  const checkpoints = [];
  const handlers = Object.fromEntries(["DISCOVER", "BUILD", "TEST", "DEPLOY", "DELIVER"].map((p) => [p, async () => { calls.push(p); return { ok: true }; }]));
  const run = createProjectLifecycleRunner({ handlers, authorize: async () => true, checkpoint: async (item) => checkpoints.push(item) });
  const result = await run({ plan: plan() });
  assert.equal(result.status, "complete");
  assert.deepEqual(calls, ["DISCOVER", "BUILD", "TEST", "DEPLOY", "DELIVER"]);
  assert.equal(checkpoints.filter((item) => item.status === "complete").length, 5);
});

test("deployment pauses until explicit authorization is true", async () => {
  let deployed = false;
  const run = createProjectLifecycleRunner({
    handlers: { DISCOVER: async () => "ok", DEPLOY: async () => { deployed = true; }, DELIVER: async () => "done" },
    authorize: async () => false
  });
  const result = await run({ plan: plan(["DISCOVER", "DEPLOY", "DELIVER"]) });
  assert.equal(result.status, "waiting_for_user");
  assert.equal(deployed, false);
  assert.equal(result.results.at(-1).phase, "DEPLOY");
});

test("missing handlers block rather than falsely completing a project", async () => {
  const run = createProjectLifecycleRunner({ handlers: { DISCOVER: async () => "ok" } });
  const result = await run({ plan: plan(["DISCOVER", "BUILD", "DELIVER"]) });
  assert.equal(result.status, "blocked");
  assert.equal(result.results.at(-1).phase, "BUILD");
});

test("phase failures stop later phases and are checkpointed", async () => {
  const checkpoints = [];
  const run = createProjectLifecycleRunner({
    handlers: { DISCOVER: async () => "ok", BUILD: async () => { throw new Error("build broke"); }, DELIVER: async () => "should not run" },
    checkpoint: async (item) => checkpoints.push(item)
  });
  const result = await run({ plan: plan(["DISCOVER", "BUILD", "DELIVER"]) });
  assert.equal(result.status, "failed");
  assert.equal(result.results.at(-1).error, "build broke");
  assert.ok(checkpoints.some((item) => item.status === "failed" && item.phase === "BUILD"));
});

test("plan validation rejects duplicate phases and unknown resume points", async () => {
  assert.throws(() => validatePlan(plan(["BUILD", "BUILD"])), /duplicate phase/);
  const run = createProjectLifecycleRunner({ handlers: { DISCOVER: async () => "ok" } });
  await assert.rejects(() => run({ plan: plan(["DISCOVER"]), startAtPhase: "BUILD" }), /not present/);
});

test("running checkpoint failure prevents phase handler execution", async () => {
  let invoked = false;
  const run = createProjectLifecycleRunner({
    handlers: { BUILD: async () => { invoked = true; } },
    checkpoint: async (item) => {
      if (item.status === "running") throw new Error("database unavailable");
    }
  });
  const result = await run({ plan: plan(["BUILD"]) });
  assert.equal(result.status, "checkpoint_failed");
  assert.equal(invoked, false);
  assert.match(result.results[0].reason, /handler was not started/);
});

test("completion checkpoint failure returns reconciliation_required without replaying later phases", async () => {
  const calls = [];
  const run = createProjectLifecycleRunner({
    handlers: {
      BUILD: async () => { calls.push("BUILD"); return { artifact: "candidate-1" }; },
      TEST: async () => { calls.push("TEST"); }
    },
    checkpoint: async (item) => {
      if (item.phase === "BUILD" && item.status === "complete") throw new Error("write lost");
    }
  });
  const result = await run({ plan: plan(["BUILD", "TEST"]) });
  assert.equal(result.status, "reconciliation_required");
  assert.deepEqual(calls, ["BUILD"]);
  assert.equal(result.results[0].status, "outcome_unknown");
});

test("failed phase remains failed even when its failure checkpoint cannot be written", async () => {
  const run = createProjectLifecycleRunner({
    handlers: { BUILD: async () => { throw new Error("compiler failed"); } },
    checkpoint: async (item) => {
      if (item.status === "failed") throw new Error("database unavailable");
    }
  });
  const result = await run({ plan: plan(["BUILD"]) });
  assert.equal(result.status, "failed");
  assert.equal(result.results[0].error, "compiler failed");
  assert.equal(result.results[0].checkpointPersisted, false);
});

