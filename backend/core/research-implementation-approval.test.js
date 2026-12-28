"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createResearchImplementationApprovalService } = require("./research-implementation-approval");

const taskId = "d".repeat(64);
const ownerId = "1200680182921081";
const reviewResult = {
  reviews: [
    { reviewRole: "agent-architecture-review", result: {
      report: "Architecture review report.",
      recommendation: { decision: "implement", confidence: 0.91 }
    } },
    { reviewRole: "independent-security-review", result: {
      report: "Independent security review report.",
      recommendation: { decision: "implement", confidence: 0.95 }
    } }
  ]
};

function makePool({ state = "completed", result = reviewResult, existingApproval = null } = {}) {
  const calls = [];
  let leaseToken = null;
  const client = {
    async query(sql, params = []) {
      calls.push({ target: "client", sql, params });
      if (sql.includes("INSERT INTO irhcf_research_implementation_approvals")) {
        leaseToken = params[4];
        if (existingApproval) return { rows: [], rowCount: 0 };
        return { rows: [{
          research_task_id: taskId, status: "creating", task_id: null,
          lease_token: leaseToken,
          lease_expires_at: "2026-12-28T12:05:00.000Z"
        }], rowCount: 1 };
      }
      if (sql.includes("SELECT research_task_id,approved_by")) {
        return { rows: [existingApproval || {
          research_task_id: taskId, status: "creating", task_id: null,
          lease_token: leaseToken,
          lease_expires_at: "2026-12-28T12:05:00.000Z"
        }] };
      }
      if (sql === "COMMIT" || sql === "ROLLBACK" || sql === "BEGIN") return { rows: [] };
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = {
    calls,
    async query(sql, params = []) {
      calls.push({ target: "pool", sql, params });
      if (sql.includes("SELECT id FROM users WHERE id=$1")) return { rows: [{ id: Number(params[0]) }] };
      if (sql.includes("SELECT id FROM users WHERE lower(email)")) return { rows: [{ id: 7 }] };
      if (sql.includes("SELECT state,payload,result FROM irhcf_research_review_jobs")) {
        return { rows: [{ state, payload: {
          source_url: "https://github.com/example/project/releases/tag/v1",
          source_title: "Example release"
        }, result }] };
      }
      if (sql.includes("SELECT id FROM tasks WHERE user_id")) return { rows: [] };
      if (sql.includes("RETURNING task_id")) return { rows: [{ task_id: params[1] }] };
      return { rows: [], rowCount: 1 };
    },
    async connect() { return client; }
  };
  return pool;
}

test("rejects non-owner and missing explicit approval before database access", async () => {
  const pool = makePool();
  const service = createResearchImplementationApprovalService({
    pool, taskEngine: { createTask: async () => ({ id: 9 }) }, ownerUserId: ownerId, ownerDbUserId: "7"
  });
  await assert.rejects(() => service.approve({
    researchTaskId: taskId, authenticatedOwnerId: "other", userId: 1,
    approvalPhrase: "APPROVE_IMPLEMENTATION", scope: "Implement the requested safe feature."
  }), error => error.code === "RESEARCH_IMPLEMENTATION_OWNER_REQUIRED");
  await assert.rejects(() => service.approve({
    researchTaskId: taskId, authenticatedOwnerId: ownerId, userId: 1,
    approvalPhrase: "yes", scope: "Implement the requested safe feature."
  }), error => error.code === "RESEARCH_IMPLEMENTATION_APPROVAL_REQUIRED");
  assert.equal(pool.calls.length, 0);
});

test("requires a completed review and an independent security report", async () => {
  const pool = makePool({ result: { reviews: [{ reviewRole: "agent-architecture-review", result: {
    report: "Only architecture.", recommendation: { decision: "implement", confidence: 0.9 }
  } }] } });
  const service = createResearchImplementationApprovalService({
    pool, taskEngine: { createTask: async () => ({ id: 9 }) }, ownerUserId: ownerId, ownerDbUserId: "7"
  });
  await assert.rejects(() => service.approve({
    researchTaskId: taskId, authenticatedOwnerId: ownerId, userId: 7,
    approvalPhrase: "APPROVE_IMPLEMENTATION", scope: "Implement the requested safe feature."
  }), error => error.code === "RESEARCH_SECURITY_REVIEW_REQUIRED");
});

test("creates an idempotent Software Factory task only after owner approval", async () => {
  const pool = makePool();
  let createdInput = null;
  const taskEngine = {
    async createTask(input) {
      createdInput = input;
      return { id: 987 };
    }
  };
  const service = createResearchImplementationApprovalService({
    pool, taskEngine, ownerUserId: ownerId, ownerDbUserId: "7",
    now: () => new Date("2026-12-28T12:00:00.000Z")
  });
  const result = await service.approve({
    researchTaskId: taskId, authenticatedOwnerId: ownerId, userId: 7,
    approvalPhrase: "APPROVE_IMPLEMENTATION",
    scope: "Implement the reviewed, zero-cost capability improvement."
  });
  assert.deepEqual(result, { status: "created", taskId: 987, reused: false });
  assert.equal(createdInput.userId, 7);
  assert.equal(createdInput.metadata.source, "irhcf_software_factory_request");
  assert.equal(createdInput.metadata.workspace, "build");
  assert.equal(createdInput.metadata.zeroCostOnly, true);
  assert.equal(createdInput.metadata.researchReviewTaskId, taskId);
  assert.match(createdInput.task, /Independent security review report/);
  assert.match(createdInput.task, /never modify main, merge, deploy/);
  assert.ok(pool.calls.some(call => call.sql.includes("idx_tasks_research_review_task_id")));
});

test("reuses an existing approved task instead of creating a duplicate", async () => {
  const pool = makePool({
    existingApproval: {
      research_task_id: taskId, status: "created", task_id: 987,
      lease_token: null, lease_expires_at: null
    }
  });
  let calls = 0;
  const service = createResearchImplementationApprovalService({
    pool, taskEngine: { createTask: async () => { calls += 1; return { id: 123 }; } },
    ownerUserId: ownerId,
    ownerDbUserId: "7"
  });
  const result = await service.approve({
    researchTaskId: taskId, authenticatedOwnerId: ownerId, userId: 7,
    approvalPhrase: "APPROVE_IMPLEMENTATION",
    scope: "Implement the reviewed, zero-cost capability improvement."
  });
  assert.deepEqual(result, { status: "created", taskId: 987, reused: true });
  assert.equal(calls, 0);
});

test("fails closed when configured owner identity does not match authenticated database user", async () => {
  const pool = makePool();
  let taskInput = null;
  const service = createResearchImplementationApprovalService({
    pool,
    taskEngine: { async createTask(input) { taskInput = input; return { id: 988 }; } },
    ownerUserId: ownerId,
    ownerEmail: "owner@example.test"
  });
  await assert.rejects(() => service.approve({
    researchTaskId: taskId,
    authenticatedOwnerId: ownerId,
    userId: ownerId,
    approvalPhrase: "APPROVE_IMPLEMENTATION",
    scope: "Implement the reviewed, zero-cost capability improvement."
  }), error => error.code === "RESEARCH_OWNER_ACCOUNT_MISMATCH");
  assert.equal(taskInput, null);
});

test("blocks implementation when the independent security specialist rejects it", async () => {
  const blockedResult = {
    reviews: [
      { reviewRole: "agent-architecture-review", result: {
        report: "Architecture supports this.", recommendation: { decision: "implement", confidence: 0.95 }
      }},
      { reviewRole: "independent-security-review", result: {
        report: "Security risk is unresolved.", recommendation: { decision: "reject", confidence: 0.99 }
      }}
    ]
  };
  const pool = makePool({ result: blockedResult });
  const service = createResearchImplementationApprovalService({
    pool, taskEngine: { createTask: async () => ({ id: 9 }) }, ownerUserId: ownerId, ownerDbUserId: "7"
  });
  await assert.rejects(() => service.approve({
    researchTaskId: taskId, authenticatedOwnerId: ownerId, userId: 7,
    approvalPhrase: "APPROVE_IMPLEMENTATION", scope: "Implement the reviewed safe feature."
  }), error => error.code === "RESEARCH_SECURITY_REVIEW_BLOCKED");
});
