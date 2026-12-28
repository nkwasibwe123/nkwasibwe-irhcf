"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createResearchReviewAutoBuildBridge } = require("./research-review-auto-build-bridge");

function review(reviewRole, overrides = {}) {
  return {
    jobId: "task:" + reviewRole,
    reviewRole,
    result: {
      report: reviewRole + " evidence-backed report",
      recommendation: {
        decision: "implement",
        confidence: 0.92,
        changes: ["Add the reviewed capability."],
        risks: ["Check compatibility."],
        tests: ["Run regression tests."],
        ...overrides
      }
    }
  };
}

function validResult(overrides = {}) {
  return {
    taskId: "a".repeat(64),
    source: {
      title: "Agent framework release",
      url: "https://github.com/example/agents/releases/tag/v2",
      summary: "A relevant release with documented capabilities."
    },
    reviews: [
      review("agent-architecture-review"),
      review("independent-security-review", { confidence: 0.96 })
    ],
    ...overrides
  };
}

function makePool({ priorTask = null, ownerRows = [{ id: 1 }], pendingResults = [] } = {}) {
  const calls = [];
  const client = {
    async query(sql, params = []) {
      calls.push({ target: "client", sql, params });
      if (sql.includes("SELECT id,status FROM tasks")) return { rows: priorTask ? [priorTask] : [] };
      return { rows: [] };
    },
    release() { calls.push({ target: "release" }); }
  };
  return {
    calls,
    async query(sql, params = []) {
      calls.push({ target: "pool", sql, params });
      if (sql.includes("SELECT id FROM users")) return { rows: ownerRows };
      if (sql.includes("SELECT task_id, result")) return { rows: pendingResults };
      if (sql.includes("UPDATE irhcf_research_review_jobs")) return { rowCount: 1, rows: [] };
      return { rows: [] };
    },
    async connect() { calls.push({ target: "connect" }); return client; }
  };
}

test("consensus requires independent security approval and a high-confidence implementation role", () => {
  const pool = makePool();
  const bridge = createResearchReviewAutoBuildBridge({
    pool, taskEngine: { async createTask() { return { id: 1 }; } },
    ownerUserId: "1"
  });
  assert.equal(bridge.evaluateConsensus(validResult()).approved, true);
  assert.equal(bridge.evaluateConsensus(validResult({
    reviews: [review("agent-architecture-review"), review("independent-security-review", { decision: "reject" })]
  })).reason, "specialist_veto");
  assert.equal(bridge.evaluateConsensus(validResult({
    reviews: [review("agent-architecture-review")]
  })).reason, "independent_security_gate_not_passed");
  assert.equal(bridge.evaluateConsensus(validResult({
    reviews: [review("agent-architecture-review", { decision: "monitor" }), review("independent-security-review")]
  })).reason, "no_high_confidence_implementation_consensus");
});

test("creates one candidate-only Software Factory task from approved research consensus", async () => {
  const pool = makePool();
  let taskInput = null;
  const bridge = createResearchReviewAutoBuildBridge({
    pool,
    taskEngine: { async createTask(input) { taskInput = input; return { id: 42 }; } },
    ownerUserId: "1200680182921081",
    ownerEmail: "owner@example.test"
  });
  const result = await bridge.persist(validResult());
  assert.equal(result.status, "candidate_task_created");
  assert.equal(result.softwareFactoryTaskId, 42);
  assert.equal(result.productionChanged, false);
  assert.equal(result.merged, false);
  assert.equal(result.deployed, false);
  assert.equal(taskInput.userId, 1);
  assert.equal(taskInput.metadata.workspace, "build");
  assert.equal(taskInput.metadata.zeroCostOnly, true);
  assert.equal(taskInput.metadata.researchReviewTaskId, "a".repeat(64));
  assert.equal(taskInput.metadata.researchAutoBuild.policy, "specialist_consensus_candidate_only");
  assert.match(taskInput.task, /https:\/\/github\.com\/example\/agents/);
  assert.ok(pool.calls.some(call => call.sql?.includes("pg_advisory_lock")));
});

test("reuses an existing candidate task without creating a duplicate", async () => {
  const pool = makePool({ priorTask: { id: 99, status: "queued" } });
  let createCalls = 0;
  const bridge = createResearchReviewAutoBuildBridge({
    pool, taskEngine: { async createTask() { createCalls += 1; return { id: 100 }; } },
    ownerUserId: "1200680182921081",
    ownerDbUserId: "1"
  });
  const result = await bridge.persist(validResult());
  assert.equal(result.status, "candidate_task_exists");
  assert.equal(result.softwareFactoryTaskId, 99);
  assert.equal(result.reused, true);
  assert.equal(createCalls, 0);
});

test("blocks rejected or incomplete consensus before creating a task", async () => {
  const pool = makePool();
  let createCalls = 0;
  const bridge = createResearchReviewAutoBuildBridge({
    pool, taskEngine: { async createTask() { createCalls += 1; return { id: 1 }; } },
    ownerUserId: "1200680182921081",
    ownerDbUserId: "1"
  });
  const result = await bridge.persist(validResult({
    reviews: [review("agent-architecture-review"), review("independent-security-review", { decision: "reject" })]
  }));
  assert.equal(result.status, "not_approved");
  assert.equal(result.taskCreated, false);
  assert.equal(createCalls, 0);
  assert.equal(pool.calls.length, 0);
});

test("fails closed when the configured owner account cannot be resolved", async () => {
  const pool = makePool({ ownerRows: [] });
  const bridge = createResearchReviewAutoBuildBridge({
    pool, taskEngine: { async createTask() { return { id: 1 }; } },
    ownerUserId: "1200680182921081",
    ownerEmail: "owner@example.test"
  });
  const result = await bridge.persist(validResult());
  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "owner_database_mapping_missing");
});

test("rejects missing owner identity and billable-style confidence settings", () => {
  assert.throws(() => createResearchReviewAutoBuildBridge({
    pool: makePool(), taskEngine: { async createTask() {} }, ownerUserId: ""
  }), /owner ID/);
  assert.throws(() => createResearchReviewAutoBuildBridge({
    pool: makePool(), taskEngine: { async createTask() {} },
    ownerUserId: "1200680182921081", minConfidence: 0.5
  }), /between 0.8 and 1/);
});

test("replays completed specialist reports after owner identity becomes available", async () => {
  const pool = makePool({
    pendingResults: [{ task_id: "a".repeat(64), result: validResult() }]
  });
  let createCalls = 0;
  const bridge = createResearchReviewAutoBuildBridge({
    pool,
    taskEngine: { async createTask() { createCalls += 1; return { id: 77 }; } },
    ownerUserId: "1200680182921081",
    ownerDbUserId: "1"
  });
  const result = await bridge.replayBlockedHandoffs(100);
  assert.deepEqual(result, { replayed: 1, taskCreated: 1 });
  assert.equal(createCalls, 1);
  assert.ok(pool.calls.some(call => call.sql?.includes("UPDATE irhcf_research_review_jobs")));
});
