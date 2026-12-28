"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Pool } = require("pg");
const { createPostgresResearchQueueRepository } = require("./research-review-postgres-queue");

test("real PostgreSQL research queue supports idempotency, leases, retries and completion",
  { skip: !process.env.DATABASE_URL },
  async () => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const repository = createPostgresResearchQueueRepository(pool);
    const taskId = crypto.randomBytes(32).toString("hex");
    const queue = {
      schema_version: 1,
      tasks: [{
        task_id: taskId,
        source_url: "https://arxiv.org/abs/2601.12345",
        source_title: "Queue integration test",
        source_summary: "Test-only research signal",
        topics: ["agent-orchestration"],
        assigned_review_roles: ["agent-architecture-review"],
        execution_authorized: false,
        production_change_allowed: false
      }]
    };
    try {
      await repository.ensureSchema();
      assert.deepEqual(await repository.ingest(queue), { received: 1, inserted: 1, duplicates: 0 });
      assert.deepEqual(await repository.ingest(queue), { received: 1, inserted: 0, duplicates: 1 });

      const claimed = await repository.claimNext("integration-worker-a", 60);
      assert.equal(claimed.task_id, taskId);
      assert.equal(claimed.attempts, 1);

      await assert.rejects(
        () => repository.complete(taskId, "not-the-lease-token-123", { recommendation: "test" }),
        error => error.code === "RESEARCH_JOB_LEASE_LOST"
      );

      await repository.fail(taskId, claimed.lease_token, "simulated transient error", {
        retry: true, retryDelaySeconds: 0
      });
      const retried = await repository.claimNext("integration-worker-b", 60);
      assert.equal(retried.task_id, taskId);
      assert.equal(retried.attempts, 2);

      const completed = await repository.complete(taskId, retried.lease_token, {
        recommendation: "verified",
        evidence: ["https://arxiv.org/abs/2601.12345"],
        productionChangeAllowed: false
      });
      assert.equal(completed.state, "completed");

      const counts = await repository.getCounts();
      assert.ok(counts.completed >= 1);
    } finally {
      await pool.query("DELETE FROM irhcf_research_review_jobs WHERE task_id=$1", [taskId]).catch(() => {});
      await pool.end();
    }
  }
);
