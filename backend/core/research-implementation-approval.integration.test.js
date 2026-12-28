"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Pool } = require("pg");
const { createPostgresResearchQueueRepository } = require("./research-review-postgres-queue");
const { createResearchImplementationApprovalService } = require("./research-implementation-approval");

test("real PostgreSQL owner approval creates exactly one Software Factory task",
  { skip: !process.env.DATABASE_URL },
  async () => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const repository = createPostgresResearchQueueRepository(pool);
    const researchTaskId = crypto.randomBytes(32).toString("hex");
    const ownerId = "1200680182921081";
    let taskCreateCalls = 0;
    const taskEngine = {
      async createTask(input) {
        taskCreateCalls += 1;
        const inserted = await pool.query(
          "INSERT INTO tasks(user_id,task,metadata) VALUES($1,$2,$3::jsonb) RETURNING id",
          [input.userId, input.task, JSON.stringify(input.metadata)]
        );
        return inserted.rows[0];
      }
    };
    const service = createResearchImplementationApprovalService({
      pool, taskEngine, ownerUserId: ownerId, ownerDbUserId: "1"
    });
    const queue = {
      schema_version: 1,
      tasks: [{
        task_id: researchTaskId,
        source_url: "https://github.com/example/project/releases/tag/v1",
        source_title: "Owner approval integration test",
        source_summary: "Test evidence",
        assigned_review_roles: ["agent-architecture-review", "independent-security-review"]
      }]
    };
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY,
          email TEXT UNIQUE
        )
      `);
      await pool.query("INSERT INTO users(id,email) VALUES(1,'irhcf-owner-integration@example.test') ON CONFLICT(id) DO NOTHING");
      await pool.query(`
        CREATE TABLE IF NOT EXISTS tasks (
          id SERIAL PRIMARY KEY,
          user_id INTEGER NOT NULL,
          task TEXT NOT NULL,
          metadata JSONB NOT NULL DEFAULT '{}'::jsonb
        )
      `);
      await repository.ensureSchema();
      await repository.ingest(queue);
      const claimed = await repository.claimNext("approval-integration-worker", 900);
      await repository.complete(researchTaskId, claimed.lease_token, {
        schemaVersion: 1,
        taskId: researchTaskId,
        reviews: [
          {
            jobId: researchTaskId + ":agent-architecture-review",
            reviewRole: "agent-architecture-review",
            result: {
              report: "Architecture supports a small implementation.",
              recommendation: { decision: "implement", confidence: 0.93 }
            }
          },
          {
            jobId: researchTaskId + ":independent-security-review",
            reviewRole: "independent-security-review",
            result: {
              report: "No blocking security concern was found in the supplied evidence.",
              recommendation: { decision: "implement", confidence: 0.95 }
            }
          }
        ]
      });

      const input = {
        researchTaskId, authenticatedOwnerId: ownerId, userId: 1,
        approvalPhrase: "APPROVE_IMPLEMENTATION",
        scope: "Implement the bounded improvement after independently verifying the evidence."
      };
      const first = await service.approve(input);
      const second = await service.approve(input);
      assert.equal(first.status, "created");
      assert.equal(second.taskId, first.taskId);
      assert.equal(second.reused, true);
      assert.equal(taskCreateCalls, 1);

      const stored = await pool.query(
        "SELECT metadata->>'researchReviewTaskId' AS research_task_id FROM tasks WHERE id=$1",
        [first.taskId]
      );
      assert.equal(stored.rows[0].research_task_id, researchTaskId);
    } finally {
      await pool.query("DELETE FROM irhcf_research_implementation_approvals WHERE research_task_id=$1", [researchTaskId]).catch(() => {});
      await pool.query("DELETE FROM tasks WHERE metadata->>'researchReviewTaskId'=$1", [researchTaskId]).catch(() => {});
      await pool.query("DELETE FROM irhcf_research_review_jobs WHERE task_id=$1", [researchTaskId]).catch(() => {});
      await pool.end();
    }
  }
);
