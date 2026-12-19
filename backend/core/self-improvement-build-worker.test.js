"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { SelfImprovementBuildWorker, buildCandidateTask } = require("./self-improvement-build-worker");

function createPool({ proposal = true } = {}) {
  const calls = [];
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes("SELECT id,user_id,target")) {
        return { rows: proposal ? [{
          id: "proposal-1", user_id: 7, target: "task reliability",
          reason: "Repeated worker crash", changes: [{ action: "add retry" }],
          evidence: [{ taskId: 42 }]
        }] : [] };
      }
      if (sql.includes("INSERT INTO tasks")) return { rows: [{ id: 99 }] };
      return { rows: [] };
    },
    release() { calls.push({ sql: "RELEASE", params: [] }); }
  };
  return { calls, pool: { async connect() { return client; } } };
}

test("disabled build queue does not create tasks or consume provider usage", async () => {
  const { pool, calls } = createPool();
  const worker = new SelfImprovementBuildWorker({ pool });
  const result = await worker.tick();
  assert.equal(result.skipped, true);
  assert.equal(worker.getRuntimeState().authorized, false);
  assert.equal(calls.length, 0);
});

test("enabled and explicitly authorized queue creates one candidate-only task transactionally", async () => {
  const { pool, calls } = createPool();
  const worker = new SelfImprovementBuildWorker({
    pool, enabled: true, allowBillableProviderUsage: true, providerConfigured: true
  });
  const result = await worker.tick();
  assert.deepEqual(result, { queued: 1, reconciled: 0, proposalId: "proposal-1", taskId: 99 });
  assert.ok(calls.some(call => call.sql === "BEGIN"));
  assert.ok(calls.some(call => call.sql === "COMMIT"));
  const taskInsert = calls.find(call => call.sql.includes("INSERT INTO tasks"));
  assert.match(taskInsert.params[1], /isolated, reviewable candidate only/i);
  assert.match(taskInsert.params[1], /do not modify production/i);
  assert.equal(JSON.parse(taskInsert.params[2]).productionMutationAllowed, false);
  assert.ok(calls.some(call => call.sql.includes("build_status='QUEUED'")));
});

test("missing provider configuration keeps queue disabled", async () => {
  const { pool, calls } = createPool();
  const worker = new SelfImprovementBuildWorker({
    pool, enabled: true, allowBillableProviderUsage: true, providerConfigured: false
  });
  assert.match(worker.getRuntimeState().disabledReason, /No supported AI provider/);
  assert.equal((await worker.tick()).skipped, true);
  assert.equal(calls.length, 0);
});

test("no proposal is a successful no-op", async () => {
  const { pool } = createPool({ proposal: false });
  const worker = new SelfImprovementBuildWorker({
    pool, enabled: true, allowBillableProviderUsage: true, providerConfigured: true
  });
  assert.deepEqual(await worker.tick(), { queued: 0, reconciled: 0, reason: "no_eligible_proposals" });
});

test("candidate task prompt includes evidence and human promotion gate", () => {
  const prompt = buildCandidateTask({ target: "x", reason: "y", changes: [], evidence: [{ source: "test" }] });
  assert.match(prompt, /approved isolated sandbox/);
  assert.match(prompt, /human approval/);
  assert.match(prompt, /Observed evidence/);
});

test("queued candidate tasks are reconciled without claiming they are verified", async () => {
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.includes("UPDATE self_improvement_proposals AS proposal")) {
        return { rows: [{ id: "proposal-done" }], rowCount: 1 };
      }
      if (sql.includes("SELECT id,user_id,target")) return { rows: [] };
      return { rows: [] };
    },
    release() {}
  };
  const worker = new SelfImprovementBuildWorker({
    pool: { async connect() { return client; } },
    enabled: true, allowBillableProviderUsage: true, providerConfigured: true
  });
  const result = await worker.tick();
  assert.equal(result.reconciled, 1);
  assert.equal(result.queued, 0);
  const reconciliation = calls.find(sql => sql.includes("UPDATE self_improvement_proposals AS proposal"));
  assert.match(reconciliation, /CANDIDATE_CREATED_UNVERIFIED/);
  assert.match(reconciliation, /FROM task_artifacts AS artifact/);
  assert.match(reconciliation, /artifact.verified = TRUE/);
  assert.match(reconciliation, /task.status IN \('COMPLETED','FAILED','CANCELLED'\)/);
});
