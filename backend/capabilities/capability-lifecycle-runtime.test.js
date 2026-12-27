"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createCapabilityLifecycleRuntime } = require("./capability-lifecycle-runtime");

test("runtime binds PostgreSQL store and blocks when research adapter is absent", async () => {
  const rows = new Map();
  const pool = { async query(sql, params = []) {
    if (sql.includes("INSERT INTO capability_lifecycle_runs")) { rows.set(params[0], JSON.parse(params[5])); return { rows: [{ id: params[0] }] }; }
    if (sql.includes("UPDATE capability_lifecycle_runs")) { rows.set(params[0], JSON.parse(params[5])); return { rows: [{ id: params[0] }] }; }
    return { rows: [] };
  }};
  const runtime = createCapabilityLifecycleRuntime({ pool, adapters: {} });
  await assert.rejects(runtime.run({ capability: "new_feature", goal: "Research and build a capability" }), error => {
    assert.match(error.message, /research/);
    assert.equal(error.lifecycleRecord.status, "failed");
    assert.equal(error.lifecycleRecord.stage, "research");
    return true;
  });
});


test("start returns the persisted lifecycle ID while long-running research continues", async () => {
  const rows = new Map();
  let finishResearch;
  const researchGate = new Promise(resolve => { finishResearch = resolve; });
  const pool = { async query(sql, params = []) {
    if (sql.includes("INSERT INTO capability_lifecycle_runs")) {
      rows.set(params[0], JSON.parse(params[5]));
      return { rows: [{ id: params[0] }] };
    }
    if (sql.includes("UPDATE capability_lifecycle_runs")) {
      rows.set(params[0], JSON.parse(params[5]));
      return { rows: [{ id: params[0] }] };
    }
    if (sql.includes("SELECT record FROM capability_lifecycle_runs")) {
      return { rows: rows.has(params[0]) ? [{ record: rows.get(params[0]) }] : [] };
    }
    return { rows: [] };
  }};
  const runtime = createCapabilityLifecycleRuntime({
    pool,
    adapters: { research: async () => researchGate }
  });
  const started = await runtime.start({
    capability: "new_feature",
    goal: "Research and build a capability",
    ownerUserId: 42
  });
  assert.ok(started.record.id);
  assert.equal(started.record.status, "running");
  assert.equal((await runtime.store.get(started.record.id)).id, started.record.id);
  finishResearch({ passed: false, sources: [] });
  const finalRecord = await started.completion;
  assert.equal(finalRecord.status, "blocked");
  assert.equal(finalRecord.stage, "research");
});

test("runtime resumes a persisted running lifecycle from its last durable stage", async () => {
  const existing = { id: "00000000-0000-4000-8000-000000000001", capability: "new_feature", goal: "Build candidate", sourceProposalId: "proposal-77", status: "running", stage: "implement", createdAt: "2026-12-22T10:00:00.000Z", updatedAt: "2026-12-22T10:00:00.000Z", repairAttempts: 0, evidence: [], artifacts: [], blockers: [], deployment: { attempted: false, verified: false }, stages: [
    { name: "research", status: "completed", result: { passed: true, sources: [{ title: "Docs", url: "https://example.org" }] } },
    { name: "design", status: "completed", result: { passed: true, plan: { files: [], acceptanceCriteria: [] } } },
    { name: "implement", status: "running", startedAt: "2026-12-22T10:00:00.000Z" }
  ] };
  const rows = new Map([[existing.id, structuredClone(existing)]]);
  const calls = [];
  const pool = { async query(sql, params = []) {
    calls.push({ sql, params });
    if (sql.includes("SELECT record FROM capability_lifecycle_runs")) return { rows: [{ record: rows.get(existing.id) }] };
    if (sql.includes("UPDATE capability_lifecycle_runs")) { rows.set(params[0], JSON.parse(params[5])); return { rows: [{ id: params[0] }] }; }
    return { rows: [] };
  }};
  const adapterCalls = [];
  const runtime = createCapabilityLifecycleRuntime({ pool, adapters: {
    research: async () => { throw new Error("completed research must not repeat"); },
    design: async () => { throw new Error("completed design must not repeat"); },
    implement: async () => { adapterCalls.push("implement"); return { passed: true, files: [{ name: "index.js", content: "module.exports = true;" }] }; },
    test: async () => { adapterCalls.push("test"); return { passed: true }; },
    securityReview: async () => { adapterCalls.push("securityReview"); return { passed: true }; },
    regression: async () => { adapterCalls.push("regression"); return { passed: true }; },
    releaseCandidate: async () => { adapterCalls.push("releaseCandidate"); return { passed: true, artifact: { kind: "unpublished_candidate" } }; }
  }});
  const started = await runtime.start({ capability: "new_feature", goal: "Build candidate", sourceProposalId: "proposal-77" });
  assert.equal(started.reused, true);
  assert.equal(started.record.id, existing.id);
  await assert.rejects(started.completion, error => error.code === "LIFECYCLE_STAGE_OUTCOME_UNKNOWN");
  assert.deepEqual(adapterCalls, []);
  assert.equal(rows.get(existing.id).status, "failed");
  assert.match(rows.get(existing.id).blockers.at(-1).reason, /refusing to repeat/);
});


test("runtime propagates emergency stop into the lifecycle coordinator", async () => {
  const rows = new Map();
  let researchCalls = 0;
  const pool = { async query(sql, params = []) {
    if (sql.includes("INSERT INTO capability_lifecycle_runs")) {
      rows.set(params[0], JSON.parse(params[5]));
      return { rows: [{ id: params[0] }] };
    }
    if (sql.includes("UPDATE capability_lifecycle_runs")) {
      rows.set(params[0], JSON.parse(params[5]));
      return { rows: [{ id: params[0] }] };
    }
    return { rows: [] };
  }};
  const runtime = createCapabilityLifecycleRuntime({
    pool,
    adapters: { research: async () => { researchCalls++; return { passed: true, sources: [{ url: "https://example.org" }] }; } },
    shouldStop: () => true
  });
  const result = await runtime.run({ capability: "new_feature", goal: "Build an unpublished candidate" });
  assert.equal(result.status, "blocked");
  assert.equal(result.stage, "research");
  assert.equal(researchCalls, 0);
});
