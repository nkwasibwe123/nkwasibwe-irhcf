"use strict";

const crypto = require("node:crypto");
const express = require("express");

const PROVIDER = "render-workflows";
const MAX_REQUEST_ID_LENGTH = 128;

function safeText(value, max = 500) {
  return String(value ?? "").replace(/\u0000/g, "").trim().slice(0, max);
}

function bearerTokenMatches(header, expectedToken) {
  const match = /^Bearer\s+(.+)$/i.exec(String(header || ""));
  if (!match || !expectedToken) return false;
  const supplied = Buffer.from(match[1], "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  if (supplied.length !== expected.length) {
    // Keep the comparison path present even for a length mismatch.
    crypto.timingSafeEqual(expected, expected);
    return false;
  }
  return crypto.timingSafeEqual(supplied, expected);
}

async function ensureWorkflowBridgeSchema(pool) {
  if (!pool || typeof pool.query !== "function") {
    throw new Error("Workflow bridge requires a PostgreSQL pool.");
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS irhcf_workflow_task_requests (
      provider TEXT NOT NULL,
      request_id VARCHAR(128) NOT NULL,
      user_id TEXT NOT NULL,
      task_id BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (provider, request_id)
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS irhcf_workflow_task_requests_task_id_idx
    ON irhcf_workflow_task_requests (task_id)
  `);
}

function buildVerificationSummary(task, verification) {
  const coverage = verification?.requirementCoverage || {};
  const verified = task?.status === "COMPLETED" &&
    verification?.verified === true &&
    coverage?.verified === true;
  const counts = coverage?.summary || {};
  const total = Number(counts.required);
  const implemented = Number(counts.implemented);
  const blocked = Array.isArray(counts.blocked) ? counts.blocked.length : null;
  const missing = Array.isArray(counts.missing) ? counts.missing.length : null;
  const invalidEvidence = Array.isArray(counts.invalidEvidence) ? counts.invalidEvidence.length : null;
  const completeCoverage =
    Number.isInteger(total) && total >= 0 &&
    Number.isInteger(implemented) && implemented === total &&
    blocked === 0 && missing === 0 && invalidEvidence === 0;
  const fullyVerified = verified && completeCoverage;
  return {
    verified: fullyVerified,
    reason: fullyVerified
      ? safeText(verification?.reason || coverage?.reason || "", 500) || null
      : "Persisted verification is incomplete or its requirement evidence is inconsistent.",
    requirementCoverage: {
      verified: coverage?.verified === true && completeCoverage,
      reason: safeText(coverage?.reason || "", 500) || null,
      total: Number.isInteger(total) && total >= 0 ? total : 0,
      implemented: Number.isInteger(implemented) && implemented >= 0 ? implemented : 0,
      blocked: blocked === null ? 0 : blocked,
      missing: missing === null ? 0 : missing,
      invalidEvidence: invalidEvidence === null ? 0 : invalidEvidence
    }
  };
}

function createWorkflowBridgeRouter({ pool, engine, tokenProvider = () => process.env.IRHCF_WORKFLOW_BRIDGE_TOKEN }) {
  if (!pool?.connect || !engine?.createTask || !engine?.getTask) {
    throw new Error("Workflow bridge requires a PostgreSQL pool and Task Engine.");
  }

  const router = express.Router();

  function authenticateWorkflow(req, res, next) {
    const expected = String(tokenProvider() || "");
    if (!expected || Buffer.byteLength(expected, "utf8") < 32) {
      return res.status(503).json({
        success: false,
        code: "WORKFLOW_BRIDGE_DISABLED",
        error: "Workflow bridge is not configured."
      });
    }
    if (!bearerTokenMatches(req.headers.authorization, expected)) {
      return res.status(401).json({
        success: false,
        code: "WORKFLOW_BRIDGE_UNAUTHORIZED",
        error: "Workflow bridge authentication failed."
      });
    }
    return next();
  }

  router.post("/v1/tasks", authenticateWorkflow, async (req, res) => {
    const requestId = safeText(req.body?.requestId, MAX_REQUEST_ID_LENGTH);
    const userId = safeText(req.body?.userId, 128);
    const taskText = typeof req.body?.task === "string" ? req.body.task : "";
    const sessionId = safeText(req.body?.sessionId, 255) || null;
    // Namespace request IDs by account to avoid cross-tenant collisions.
    const idempotencyRequestId = crypto.createHash("sha256")
      .update(userId, "utf8").update("\u0000").update(requestId, "utf8").digest("hex");

    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(requestId) ||
        !userId || !taskText.trim() || taskText.length > 100000 ||
        taskText.includes("\u0000")) {
      return res.status(400).json({
        success: false,
        code: "WORKFLOW_BRIDGE_INPUT_INVALID",
        error: "requestId, userId and a task of at most 100000 characters are required."
      });
    }

    const client = await pool.connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN");
      transactionOpen = true;

      await client.query(
        `INSERT INTO irhcf_workflow_task_requests
           (provider, request_id, user_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (provider, request_id) DO NOTHING`,
        [PROVIDER, idempotencyRequestId, userId]
      );

      const existing = await client.query(
        `SELECT user_id, task_id
         FROM irhcf_workflow_task_requests
         WHERE provider = $1 AND request_id = $2
         FOR UPDATE`,
        [PROVIDER, idempotencyRequestId]
      );
      const row = existing.rows[0];
      if (!row) throw new Error("Idempotency record could not be locked.");
      if (String(row.user_id) !== userId) {
        await client.query("ROLLBACK");
        transactionOpen = false;
        return res.status(409).json({
          success: false,
          code: "WORKFLOW_BRIDGE_IDEMPOTENCY_CONFLICT",
          error: "requestId is already bound to a different account."
        });
      }

      if (row.task_id !== null && row.task_id !== undefined) {
        const task = await engine.getTask(Number(row.task_id), userId);
        if (!task) throw new Error("Idempotency record references a missing task.");
        await client.query("COMMIT");
        transactionOpen = false;
        return res.status(200).json({
          success: true,
          created: false,
          taskId: task.id,
          status: task.status
        });
      }

      const created = await engine.createTask({
        userId,
        task: taskText,
        sessionId,
        metadata: {
          workflowBridge: {
            provider: PROVIDER,
            version: 1
          }
        },
        dbClient: client
      });

      await client.query(
        `UPDATE irhcf_workflow_task_requests
         SET task_id = $3, updated_at = CURRENT_TIMESTAMP
         WHERE provider = $1 AND request_id = $2`,
        [PROVIDER, idempotencyRequestId, created.id]
      );
      await client.query("COMMIT");
      transactionOpen = false;

      return res.status(201).json({
        success: true,
        created: true,
        taskId: created.id,
        status: created.status
      });
    } catch (error) {
      if (transactionOpen) await client.query("ROLLBACK").catch(() => {});
      console.error("[WORKFLOW BRIDGE] Task creation failed:", safeText(error?.message || error, 500));
      return res.status(500).json({
        success: false,
        code: "WORKFLOW_BRIDGE_CREATE_FAILED",
        error: "Could not create or recover the IRHCF task."
      });
    } finally {
      client.release();
    }
  });

  router.get("/v1/tasks/:taskId", authenticateWorkflow, async (req, res) => {
    const taskId = Number(req.params.taskId);
    const userId = safeText(req.query?.userId, 128);
    if (!Number.isSafeInteger(taskId) || taskId <= 0 || !userId) {
      return res.status(400).json({
        success: false,
        code: "WORKFLOW_BRIDGE_LOOKUP_INVALID",
        error: "A valid taskId and userId are required."
      });
    }

    try {
      const task = await engine.getTask(taskId, userId);
      if (!task) {
        return res.status(404).json({
          success: false,
          code: "WORKFLOW_BRIDGE_TASK_NOT_FOUND",
          error: "Task not found for this account."
        });
      }

      const runResult = await pool.query(
        `SELECT output->'verification' AS verification
         FROM task_runs
         WHERE task_id = $1
         ORDER BY run_number DESC
         LIMIT 1`,
        [taskId]
      );
      const verification = runResult.rows?.[0]?.verification || null;
      const verificationSummary = buildVerificationSummary(task, verification);

      return res.json({
        success: true,
        task: {
          taskId: task.id,
          status: safeText(task.status, 40),
          progress: Math.max(0, Math.min(100, Number(task.progress) || 0)),
          progressMessage: safeText(task.progress_message, 500),
          createdAt: task.created_at || null,
          updatedAt: task.updated_at || null,
          completedAt: task.completed_at || null,
          verification: verificationSummary
        }
      });
    } catch (error) {
      console.error("[WORKFLOW BRIDGE] Task lookup failed:", safeText(error?.message || error, 500));
      return res.status(500).json({
        success: false,
        code: "WORKFLOW_BRIDGE_LOOKUP_FAILED",
        error: "Could not load the IRHCF task status."
      });
    }
  });

  return router;
}

module.exports = {
  PROVIDER,
  bearerTokenMatches,
  buildVerificationSummary,
  createWorkflowBridgeRouter,
  ensureWorkflowBridgeSchema
};
