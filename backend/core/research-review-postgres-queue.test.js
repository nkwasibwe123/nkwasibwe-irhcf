"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createPostgresResearchQueueRepository, validateQueue } = require("./research-review-postgres-queue");

function sampleQueue() {
  return {
    schema_version: 1,
    tasks: [{
      task_id: "b".repeat(64),
      source_url: "https://github.com/example/project/releases/tag/v2",
      source_title: "Research release",
      assigned_review_roles: ["agent-architecture-review"],
      execution_authorized: false,
      production_change_allowed: false
    }]
  };
}

function mockPool() {
  const calls = [];
  const client = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes("INSERT INTO irhcf_research_review_jobs")) {
        return { rowCount: 1, rows: [{ task_id: params[0] }] };
      }
      return { rowCount: 0, rows: [] };
    },
    release() {}
  };
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes("RETURNING job.task_id")) {
        return { rows: [{
          task_id: "b".repeat(64), lease_token: params[2],
          lease_owner: params[1], attempts: 1, payload: sampleQueue().tasks[0]
        }] };
      }
      if (sql.includes("RETURNING task_id,state,completed_at")) {
        return { rows: [{ task_id: params[0], state: "completed" }] };
      }
      if (sql.includes("RETURNING task_id,state,attempts,available_at")) {
        return { rows: [{ task_id: params[0], state: params[5] ? "awaiting_review" : "failed" }] };
      }
      return { rows: [], rowCount: 0 };
    },
    async connect() { return client; }
  };
}

test("validates and deduplicates bounded review queue input", () => {
  const queue = sampleQueue();
  queue.tasks.push({ ...queue.tasks[0] });
  assert.equal(validateQueue(queue).length, 1);
  queue.tasks[0].source_url = "javascript:alert(1)";
  assert.throws(() => validateQueue(queue), /Invalid research review queue task/);
});

test("ingests idempotently with a database transaction", async () => {
  const pool = mockPool();
  const repo = createPostgresResearchQueueRepository(pool);
  const result = await repo.ingest(sampleQueue());
  assert.deepEqual(result, { received: 1, inserted: 1, duplicates: 0 });
  assert.ok(pool.calls.some(call => call.sql === "BEGIN"));
  assert.ok(pool.calls.some(call => call.sql === "COMMIT"));
  assert.ok(pool.calls.some(call => call.sql.includes("ON CONFLICT(task_id) DO NOTHING")));
});

test("claims a job with a lease and uses SKIP LOCKED for parallel workers", async () => {
  const pool = mockPool();
  const repo = createPostgresResearchQueueRepository(pool, {
    randomUUID: () => "lease-token-123456789",
    now: () => new Date("2026-12-28T00:00:00.000Z")
  });
  const job = await repo.claimNext("worker-a");
  assert.equal(job.lease_token, "lease-token-123456789");
  const claim = pool.calls.find(call => call.sql.includes("FOR UPDATE SKIP LOCKED"));
  assert.ok(claim);
  await assert.rejects(() => repo.claimNext("worker-b", 5), /leaseSeconds/);
});

test("completion requires the current unexpired lease token", async () => {
  const pool = mockPool();
  const repo = createPostgresResearchQueueRepository(pool);
  const result = await repo.complete("b".repeat(64), "valid-lease-token-123", { recommendation: "observe" });
  assert.equal(result.state, "completed");
  const update = pool.calls.find(call => call.sql.includes("RETURNING task_id,state,completed_at"));
  assert.match(update.sql, /lease_expires_at >/);
  await assert.rejects(
    () => repo.complete("b".repeat(64), "valid-lease-token-123", { bad: BigInt(1) }),
    /Do not know how to serialize/
  );
});

test("failed jobs can be terminal or safely rescheduled", async () => {
  const pool = mockPool();
  const repo = createPostgresResearchQueueRepository(pool);
  const result = await repo.fail("b".repeat(64), "valid-lease-token-123", "temporary provider failure", { retry: true, retryDelaySeconds: 30 });
  assert.equal(result.state, "awaiting_review");
  const update = pool.calls.find(call => call.sql.includes("RETURNING task_id,state,attempts,available_at"));
  assert.equal(update.params[5], true);
});

test("recovery requeues only audited transient provider failures", async () => {
  const pool = mockPool();
  const repository = createPostgresResearchQueueRepository(pool);
  const result = await repository.requeueTransientFailures(100);
  assert.equal(result.requeued, 0);
  const recovery = pool.calls.find(call => call.sql.includes("verified_zero_cost_provider_available"));
  assert.ok(recovery);
  assert.match(recovery.sql, /AI_PROVIDERS_UNAVAILABLE/);
  assert.match(recovery.sql, /ZERO_COST_PROVIDER_UNAVAILABLE/);
  assert.match(recovery.sql, /HTTP 429/);
  assert.match(recovery.sql, /system-provider-recovery/);
  assert.match(recovery.sql, /COUNT\(\*\).*< 3/s);
});
