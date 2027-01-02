"use strict";

/**
 * NKWASIBWE IRHCF
 * PERSISTENT TASK ENGINE + WORKER
 *
 * Responsibilities:
 * - Persist long-running tasks in PostgreSQL.
 * - Use the tasks table itself as the durable queue.
 * - Claim work safely with row locks.
 * - Persist progress/checkpoints.
 * - Create task runs and agent runs.
 * - Execute through an injected orchestrator/executor.
 * - Verify results before completion.
 * - Retry/repair through explicit lifecycle states.
 *
 * This module never executes arbitrary code by itself.
 * Side effects are delegated to approved callbacks.
 */

const crypto = require("crypto");
const express = require("express");
const { buildTaskArtifacts, requestedArtifacts } = require("./task-artifacts");
const { buildRequestCapabilityPlan, buildUserRequirementManifest } = require("./request-capability-planner");
const { analyzeTask } = require("./task-orchestrator");
const { createSoftwareFactoryRepositoryAdapter } = require("./software-factory-repository-adapter");
const { createSoftwareFactoryCandidateService, isSoftwareFactoryMetadata } = require("./software-factory-candidate-service");
const { reviewTaskQuality } = require("./quality-guardian");
const { createRequestFingerprint, normalizeExecutionDeadline, createAuditEvent } = require("./task-lifecycle-controls");

const TASK_STATES = Object.freeze({
  PLANNED: "PLANNED",
  RUNNING: "RUNNING",
  PAUSED: "PAUSED",
  WAITING_FOR_TOOL: "WAITING_FOR_TOOL",
  WAITING_FOR_USER: "WAITING_FOR_USER",
  REPAIRING: "REPAIRING",
  VERIFYING: "VERIFYING",
  COMPLETED: "COMPLETED",
  FAILED: "FAILED",
  CANCELLED: "CANCELLED"
});

const TERMINAL_STATES = new Set([
  TASK_STATES.COMPLETED,
  TASK_STATES.FAILED,
  TASK_STATES.CANCELLED
]);

const DEFAULTS = Object.freeze({
  pollIntervalMs: 2000,
  maxConcurrency: 2,
  maxAttempts: 3,
  lockTimeoutMs: 10 * 60 * 1000,
  progressMessageMax: 1000,
  checkpointMaxBytes: 50000
});

function safeText(value, max = 5000) {
  return String(value ?? "")
    .replace(/\u0000/g, "")
    .trim()
    .slice(0, max);
}

function safeJson(value, fallback = {}) {
  try {
    return JSON.parse(
      JSON.stringify(value ?? fallback)
    );
  } catch {
    return fallback;
  }
}

function normalizePriority(value) {
  const n = Number(value);
  return Number.isFinite(n)
    ? Math.min(100, Math.max(0, Math.trunc(n)))
    : 1;
}

function normalizeStatus(value) {
  const status = safeText(value, 40).toUpperCase();
  return Object.values(TASK_STATES).includes(status)
    ? status
    : TASK_STATES.PLANNED;
}

function createWorkerId() {
  return `irhcf-worker-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
}

function nowIso() {
  return new Date().toISOString();
}

function isUsableTaskResult(result) {
  if (result === null || result === undefined) return false;
  if (typeof result === "string") return result.trim().length > 0;
  if (typeof result !== "object" || Array.isArray(result)) return false;
  // Failed provider/orchestrator envelopes must not pass because they contain diagnostic text.
  if (result.success === false || result.result?.success === false || result.error) return false;
  if (result.agent?.responseQuality?.verified === false) return false;

  // A verified file bundle is itself a deliverable. Some executors return the
  // generated artifacts without a separate prose response; rejecting those
  // results caused valid website tasks to fail response-quality verification.
  let verifiedArtifactBundle = false;
  if (result.taskAction?.required) {
    const artifacts = Array.isArray(result.taskAction.artifacts)
      ? result.taskAction.artifacts
      : [];
    const verified = new Set(
      artifacts
        .filter(item =>
          item?.verified === true &&
          typeof item?.content === "string" &&
          item.content.trim()
        )
        .map(item => item.name)
    );
    const expected = Array.isArray(result.taskAction.expectedFiles)
      ? result.taskAction.expectedFiles
      : [];
    verifiedArtifactBundle = expected.length
      ? expected.every(name => verified.has(name))
      : artifacts.some(item =>
          item?.verified === true &&
          typeof item?.content === "string" &&
          item.content.trim()
        );
    if (!verifiedArtifactBundle) return false;
  }

  const contentCandidates = [
    typeof result.response === "string" ? result.response : result.response?.content,
    result.answer,
    result.output,
    result.content,
    result.result?.output_text
  ];

  return verifiedArtifactBundle || contentCandidates.some(
    value => typeof value === "string" && value.trim().length > 0
  );
}

class TaskEngine {
  constructor(options = {}) {
    if (!options.pool) {
      throw new Error("TaskEngine requires a PostgreSQL pool.");
    }

    this.pool = options.pool;
    this.executor =
      typeof options.executor === "function"
        ? options.executor
        : null;
    this.verifier =
      typeof options.verifier === "function"
        ? options.verifier
        : null;
    this.repairer =
      typeof options.repairer === "function"
        ? options.repairer
        : null;

    const softwareFactoryRepositoryAdapter = options.softwareFactoryRepositoryAdapter || createSoftwareFactoryRepositoryAdapter();
    this.softwareFactoryCandidateService = options.softwareFactoryCandidateService ||
      createSoftwareFactoryCandidateService({
        repositoryAdapter: softwareFactoryRepositoryAdapter,
        sandboxRunner: options.softwareFactorySandboxRunner || null
      });
    this.softwareFactoryCandidatePublisher = options.softwareFactoryCandidatePublisher &&
      typeof options.softwareFactoryCandidatePublisher.publish === "function"
      ? options.softwareFactoryCandidatePublisher
      : null;

    this.pollIntervalMs =
      Number(options.pollIntervalMs) > 0
        ? Number(options.pollIntervalMs)
        : DEFAULTS.pollIntervalMs;

    this.maxConcurrency =
      Number(options.maxConcurrency) > 0
        ? Math.min(16, Math.trunc(options.maxConcurrency))
        : DEFAULTS.maxConcurrency;

    this.defaultMaxAttempts =
      Number(options.maxAttempts) > 0
        ? Math.min(20, Math.trunc(options.maxAttempts))
        : DEFAULTS.maxAttempts;

    this.lockTimeoutMs =
      Number(options.lockTimeoutMs) > 0
        ? Number(options.lockTimeoutMs)
        : DEFAULTS.lockTimeoutMs;

    this.leaseHeartbeatIntervalMs =
      Number(options.leaseHeartbeatIntervalMs) > 0
        ? Math.max(250, Math.min(Number(options.leaseHeartbeatIntervalMs), this.lockTimeoutMs / 2))
        : Math.max(1000, Math.min(60_000, Math.floor(this.lockTimeoutMs / 3)));

    this.workerId = options.workerId || createWorkerId();
    this.running = false;
    this.tickInProgress = false;
    this.activeRuns = 0;
    this.timer = null;
    this.activeTaskControllers = new Map();
    this.shutdownGracePeriodMs = Number.isFinite(Number(options.shutdownGracePeriodMs))
      ? Math.max(0, Math.min(120000, Number(options.shutdownGracePeriodMs)))
      : 10000;
  }

  async recordLifecycleEvent(event, queryable = this.pool) {
    const safeEvent = createAuditEvent(event);
    try {
      await queryable.query(
        `INSERT INTO audit_events
          (user_id, action, platform, resource, status, risk, metadata, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
        [
          safeEvent.userId && /^\\d+$/.test(safeEvent.userId) ? Number(safeEvent.userId) : null,
          safeEvent.eventType, "task_engine", safeEvent.taskId, safeEvent.outcome,
          safeEvent.details.risk || null,
          safeJson({ schemaVersion: safeEvent.schemaVersion, actorType: safeEvent.actorType, details: safeEvent.details }),
          safeEvent.occurredAt
        ]
      );
      return true;
    } catch (error) {
      // Inside a caller-owned transaction, propagate failure so the task and
      // its audit record either commit together or both roll back.
      if (queryable !== this.pool) throw error;
      console.error("[TASK ENGINE] Lifecycle audit persistence failed:", error?.message || error);
      return false;
    }
  }

  async persistRequiredApprovals(queryable, task, userId, taskAnalysis) {
    const approvals = Array.isArray(taskAnalysis?.approvalRequirements?.approvals)
      ? taskAnalysis.approvalRequirements.approvals : [];
    const unique = [...new Map(approvals
      .filter(item => item?.required === true && typeof item.action === "string")
      .map(item => [item.action, item])).values()];
    for (const item of unique) {
      await queryable.query(
        `INSERT INTO task_approval_requests
          (task_id, user_id, action, status, reason, requested_by, expires_at)
         VALUES ($1, $2, $3, 'pending', $4, $2, CURRENT_TIMESTAMP + INTERVAL '7 days')
         ON CONFLICT (task_id, user_id, action) DO NOTHING`,
        [task.id, userId, String(item.action).slice(0, 120), String(item.reason || "High-impact task requires explicit approval.").slice(0, 1000)]
      );
    }
    return unique.length;
  }
  async createTask({
    userId,
    task,
    sessionId = null,
    priority = 1,
    metadata = {},
    maxAttempts = this.defaultMaxAttempts,
    idempotencyKey = null
  }) {
    const cleanTask = String(task ?? "");

    if (!userId) {
      throw new Error("Authenticated user is required.");
    }

    if (!cleanTask.trim()) {
      throw new Error("Task text is required.");
    }
    if (cleanTask.includes("\u0000")) {
      throw new Error("Task text contains a null byte and cannot be stored safely.");
    }
    if (cleanTask.length > 100000) {
      throw new Error("Task text exceeds the 100000-character storage limit; nothing was truncated.");
    }

    const requestFingerprint = createRequestFingerprint({ userId, sessionId, task: cleanTask });
    const deadlinePolicy = normalizeExecutionDeadline({
      deadlineAt: metadata?.taskDeadlineAt,
      executionTimeoutMs: metadata?.taskExecutionTimeoutMs
    });
    const requirementManifest = buildUserRequirementManifest(cleanTask);
    const taskMetadata = safeJson({
      ...metadata,
      originalUserRequest: cleanTask,
      lifecycleControls: { requestFingerprint, deadlinePolicy },
      userRequirementManifest: requirementManifest,
      // Preserve deterministic multi-agent analysis for the executor. This
      // is planning context only; execution and authorization remain in the
      // injected executor and existing policy gates.
      taskAnalysis: metadata?.taskAnalysis || analyzeTask(cleanTask, {
        userId,
        sessionId,
        chatProfile: metadata?.chatProfile || null
      }),
      // The chat endpoint and direct task API share the same planner. A caller
      // may provide a registry-enriched plan; otherwise never skip preflight.
      requestCapabilityPlan: metadata?.requestCapabilityPlan ||
        buildRequestCapabilityPlan({ task: cleanTask })
    });

    const attemptsLimit = Math.min(
      20,
      Math.max(1, Math.trunc(Number(maxAttempts) || this.defaultMaxAttempts))
    );

    const insertTask = async (queryable) => {
      const result = await queryable.query(
        `INSERT INTO tasks
          (user_id, task, status, priority, attempts, max_attempts, session_id,
           progress, checkpoint, metadata, next_run_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 0, $5, $6, 0, '{}'::jsonb, $7,
                 CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         RETURNING *`,
        [userId, cleanTask, TASK_STATES.PLANNED, normalizePriority(priority),
         attemptsLimit, sessionId ? safeText(sessionId, 255) : null, taskMetadata]
      );
      return result.rows[0];
    };

    const cleanIdempotencyKey = idempotencyKey == null ? "" : safeText(idempotencyKey, 200);
    if (!cleanIdempotencyKey) {
      // Task creation and all required approval rows must commit atomically.
      // Otherwise an approval-write failure could leave a high-impact task
      // queued with no approval rows for the worker gate to discover.
      const client = await this.pool.connect();
      try {
        await client.query("BEGIN");
        const created = await insertTask(client);
        await this.persistRequiredApprovals(client, created, userId, taskMetadata.taskAnalysis);
        await this.recordLifecycleEvent({
          eventType: "task.created", taskId: created?.id, userId, actorType: "user",
          outcome: "accepted", details: { status: created?.status, requestFingerprint }
        }, client);
        await client.query("COMMIT");
        return created;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }
    if (cleanIdempotencyKey.length < 8) {
      const error = new Error("Idempotency-Key must contain at least 8 characters.");
      error.code = "INVALID_IDEMPOTENCY_KEY";
      throw error;
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO task_idempotency_keys (user_id, idempotency_key, request_fingerprint)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id, idempotency_key) DO NOTHING`,
        [userId, cleanIdempotencyKey, requestFingerprint]
      );
      const reservation = await client.query(
        `SELECT request_fingerprint, task_id FROM task_idempotency_keys
         WHERE user_id = $1 AND idempotency_key = $2 FOR UPDATE`,
        [userId, cleanIdempotencyKey]
      );
      const existing = reservation.rows[0];
      if (!existing) throw new Error("Unable to reserve task idempotency key.");
      if (existing.request_fingerprint !== requestFingerprint) {
        const error = new Error("Idempotency-Key was already used for a different task request.");
        error.code = "IDEMPOTENCY_KEY_CONFLICT";
        throw error;
      }
      if (existing.task_id != null) {
        const prior = await client.query(
          "SELECT * FROM tasks WHERE id = $1 AND user_id = $2 LIMIT 1",
          [existing.task_id, userId]
        );
        if (!prior.rows[0]) {
          const error = new Error("The task associated with this idempotency key no longer exists.");
          error.code = "IDEMPOTENCY_RESULT_UNAVAILABLE";
          throw error;
        }
        await client.query("COMMIT");
        return prior.rows[0];
      }
      const created = await insertTask(client);
      await this.persistRequiredApprovals(client, created, userId, taskMetadata.taskAnalysis);
      await client.query(
        `UPDATE task_idempotency_keys SET task_id = $3, updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1 AND idempotency_key = $2`,
        [userId, cleanIdempotencyKey, created.id]
      );
      await this.recordLifecycleEvent({
        eventType: "task.created", taskId: created?.id, userId, actorType: "user",
        outcome: "accepted", details: { status: created?.status, requestFingerprint, idempotent: true }
      }, client);
      await client.query("COMMIT");
      return created;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async saveTaskArtifacts(task, executionResult) {
    // A task's final artifact set replaces earlier retry output atomically.
    // Lock and re-check the task row so stale workers cannot delete or overwrite
    // artifacts after losing their lease.
    if (!task?.worker_id || task.worker_id !== this.workerId) return 0;

    const candidates = Array.isArray(executionResult?.taskAction?.artifacts)
      ? executionResult.taskAction.artifacts
      : [];
    const artifacts = candidates
      .filter(item =>
        item?.verified === true &&
        typeof item.name === "string" &&
        /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(item.name) &&
        !item.name.includes("..") &&
        typeof item.content === "string" &&
        item.content.length > 0 &&
        Buffer.byteLength(item.content, "utf8") <= 512000)
      .map(item => ({
        name: item.name,
        mime_type: typeof item.mimeType === "string" ? item.mimeType.slice(0, 160) : "application/octet-stream",
        content: item.content,
        bytes: Buffer.byteLength(item.content, "utf8"),
        verification: typeof item.verification === "string" ? item.verification.slice(0, 500) : null
      }));

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const ownership = await client.query(
        `SELECT id
         FROM tasks
         WHERE id = $1
           AND user_id = $2
           AND worker_id = $3
           AND status = $4
         FOR UPDATE`,
        [task.id, task.user_id, this.workerId, TASK_STATES.VERIFYING]
      );

      if (!ownership.rows?.length) {
        await client.query("ROLLBACK");
        return 0;
      }

      // Remove files from previous attempts that are not part of this verified
      // result. An empty verified artifact list must also clear stale files.
      await client.query(
        `DELETE FROM task_artifacts
         WHERE task_id = $1 AND user_id = $2`,
        [task.id, task.user_id]
      );

      if (!artifacts.length) {
        await client.query("COMMIT");
        return 0;
      }

      const result = await client.query(
        `INSERT INTO task_artifacts
           (task_id, user_id, name, mime_type, content, bytes, verified, verification)
         SELECT $1, $2, item.name, item.mime_type, item.content, item.bytes, TRUE, item.verification
         FROM jsonb_to_recordset($3::jsonb) AS item(
           name TEXT, mime_type TEXT, content TEXT, bytes INTEGER, verification TEXT
         )
         RETURNING name`,
        [task.id, task.user_id, JSON.stringify(artifacts)]
      );
      await client.query("COMMIT");
      return Number(result.rowCount ?? result.rows?.length ?? 0);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async getTaskArtifact(taskId, userId, filename) {
    const result = await this.pool.query(
      `SELECT artifact.name, artifact.mime_type, artifact.content,
              artifact.bytes, artifact.verified, artifact.verification
       FROM task_artifacts AS artifact
       INNER JOIN tasks AS task
         ON task.id = artifact.task_id
        AND task.user_id = artifact.user_id
       WHERE task.id = $1
         AND task.user_id = $2
         AND task.status = $3
         AND artifact.name = $4
         AND artifact.verified = TRUE
       LIMIT 1`,
      [taskId, userId, TASK_STATES.COMPLETED, filename]
    );
    return result.rows[0] || null;
  }

  async getTask(taskId, userId) {
    const result = await this.pool.query(
      `SELECT *
       FROM tasks
       WHERE id = $1
         AND user_id = $2
       LIMIT 1`,
      [taskId, userId]
    );

    return result.rows[0] || null;
  }

  async listTasks(userId, {
    status = null,
    limit = 50,
    offset = 0
  } = {}) {
    const safeLimit = Math.min(
      100,
      Math.max(1, Math.trunc(Number(limit) || 50))
    );
    const safeOffset = Math.max(
      0,
      Math.trunc(Number(offset) || 0)
    );

    const params = [userId];
    let where = "user_id = $1";

    if (status) {
      params.push(normalizeStatus(status));
      where += ` AND status = $${params.length}`;
    }

    params.push(safeLimit, safeOffset);

    const result = await this.pool.query(
      `SELECT *
       FROM tasks
       WHERE ${where}
       ORDER BY priority DESC, created_at ASC
       LIMIT $${params.length - 1}
       OFFSET $${params.length}`,
      params
    );

    return result.rows;
  }

  async updateProgress(taskId, {
    progress = null,
    message = "",
    checkpoint = {},
    status = null,
    workerId = this.workerId
  } = {}) {
    const boundedProgress =
      progress === null || progress === undefined
        ? null
        : Math.min(100, Math.max(0, Number(progress) || 0));

    const cleanMessage = safeText(
      message,
      DEFAULTS.progressMessageMax
    );

    const cleanCheckpoint = safeJson(checkpoint);
    const checkpointBytes =
      Buffer.byteLength(
        JSON.stringify(cleanCheckpoint),
        "utf8"
      );

    if (checkpointBytes > DEFAULTS.checkpointMaxBytes) {
      throw new Error("Task checkpoint is too large.");
    }

    const result = await this.pool.query(
      `UPDATE tasks
       SET
         progress = COALESCE($2, progress),
         progress_message = CASE
           WHEN $3 = '' THEN progress_message
           ELSE $3
         END,
         checkpoint = CASE
           WHEN $4::jsonb = '{}'::jsonb
             THEN checkpoint
           ELSE $4::jsonb
         END,
         status = COALESCE($5, status),
         updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
         AND worker_id = $6
         AND status IN ('RUNNING', 'VERIFYING')
       RETURNING *`,
      [
        taskId,
        boundedProgress,
        cleanMessage,
        cleanCheckpoint,
        status ? normalizeStatus(status) : null,
        workerId
      ]
    );

    return result.rows[0] || null;
  }

  async pauseTask(taskId, userId) {
    return this.transitionOwnedTask(
      taskId, userId, TASK_STATES.PAUSED, "Task paused by user.", {},
      [TASK_STATES.PLANNED, TASK_STATES.RUNNING, TASK_STATES.VERIFYING, TASK_STATES.WAITING_FOR_TOOL, TASK_STATES.WAITING_FOR_USER]
    );
  }

  async resumeTask(taskId, userId) {
    return this.transitionOwnedTask(
      taskId, userId, TASK_STATES.PLANNED, "Task resumed.", {},
      [TASK_STATES.PAUSED]
    );
  }

  async cancelTask(taskId, userId) {
    return this.transitionOwnedTask(
      taskId,
      userId,
      TASK_STATES.CANCELLED,
      "Task cancelled by user.",
      { cancelled: true },
      [TASK_STATES.PLANNED, TASK_STATES.RUNNING, TASK_STATES.PAUSED, TASK_STATES.WAITING_FOR_TOOL, TASK_STATES.WAITING_FOR_USER, TASK_STATES.REPAIRING, TASK_STATES.VERIFYING]
    );
  }

  async transitionOwnedTask(
    taskId,
    userId,
    status,
    message,
    metadata = {},
    allowedSourceStates = [TASK_STATES.PLANNED, TASK_STATES.RUNNING, TASK_STATES.PAUSED, TASK_STATES.WAITING_FOR_TOOL, TASK_STATES.WAITING_FOR_USER, TASK_STATES.REPAIRING, TASK_STATES.VERIFYING]
  ) {
    const result = await this.pool.query(
      `UPDATE tasks
       SET
         status = $3,
         progress_message = $4,
         metadata = COALESCE(metadata, '{}'::jsonb) || $5::jsonb,
         worker_id = NULL,
         locked_at = NULL,
         updated_at = CURRENT_TIMESTAMP,
         completed_at = CASE
           WHEN $3 IN ('COMPLETED', 'FAILED', 'CANCELLED')
             THEN CURRENT_TIMESTAMP
           ELSE completed_at
         END
       WHERE id = $1
         AND user_id = $2
         AND status = ANY($6::text[])
       RETURNING *`,
      [taskId, userId, status, safeText(message, DEFAULTS.progressMessageMax), safeJson(metadata), allowedSourceStates]
    );
    const updated = result.rows[0] || null;
    if (updated) {
      await this.recordLifecycleEvent({
        eventType: "task." + String(status).toLowerCase(), taskId, userId,
        actorType: "user", outcome: "accepted",
        details: { fromStates: allowedSourceStates, toStatus: status }
      });
    }
    if (updated && [TASK_STATES.PAUSED, TASK_STATES.CANCELLED].includes(status)) {
      const interruption = new Error(
        status === TASK_STATES.PAUSED ? "Task paused by user." : "Task cancelled by user."
      );
      // These are intentional user-directed state transitions, not execution
      // failures. The executor catch path must close run records as interrupted
      // and must never route them through automatic repair/retry.
      interruption.code = "TASK_INTERRUPTED";
      this.activeTaskControllers.get(String(taskId))?.abort(interruption);
    }
    return updated;
  }

  async claimNextTask() {
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");

      const result = await client.query(
        `SELECT *
         FROM tasks
         WHERE status = $1
           AND attempts < max_attempts
           AND (next_run_at IS NULL OR next_run_at <= CURRENT_TIMESTAMP)
         ORDER BY priority DESC, created_at ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1`,
        [TASK_STATES.PLANNED]
      );

      if (!result.rows.length) {
        await client.query("COMMIT");
        return null;
      }

      const task = result.rows[0];

      const updated = await client.query(
        `UPDATE tasks
         SET
           status = $2,
           worker_id = $3,
           locked_at = CURRENT_TIMESTAMP,
           started_at = COALESCE(started_at, CURRENT_TIMESTAMP),
           attempts = attempts + 1,
           progress_message = $4,
           updated_at = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING *`,
        [
          task.id,
          TASK_STATES.RUNNING,
          this.workerId,
          "Worker claimed task."
        ]
      );

      await this.recordLifecycleEvent({
        eventType: "task.claimed", taskId: task.id, userId: task.user_id,
        actorType: "worker", outcome: "accepted",
        details: { workerId: this.workerId, attempt: Number(updated.rows[0]?.attempts || 0) }
      }, client);
      await client.query("COMMIT");
      return updated.rows[0] || null;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {}
      throw error;
    } finally {
      client.release();
    }
  }

  async createTaskRun(task) {
    const result = await this.pool.query(
      `INSERT INTO task_runs
        (
          task_id,
          run_number,
          status,
          input,
          started_at
        )
       VALUES
        (
          $1,
          $2,
          'started',
          $3::jsonb,
          CURRENT_TIMESTAMP
        )
       RETURNING *`,
      [
        task.id,
        Number(task.attempts) || 1,
        safeJson({
          task: task.task,
          sessionId: task.session_id,
          checkpoint: task.checkpoint || {}
        })
      ]
    );

    return result.rows[0];
  }

  async createAgentRun(task, taskRun) {
    const result = await this.pool.query(
      `INSERT INTO agent_runs
        (
          user_id,
          task_id,
          goal,
          status,
          plan,
          metadata,
          started_at
        )
       VALUES
        (
          $1,
          $2,
          $3,
          'executing',
          '[]'::jsonb,
          $4::jsonb,
          CURRENT_TIMESTAMP
        )
       RETURNING *`,
      [
        task.user_id,
        task.id,
        task.task,
        safeJson({
          taskRunId: taskRun.id,
          workerId: this.workerId
        })
      ]
    );

    return result.rows[0];
  }

  async createAgentStep(agentRun, phase, description) {
    const result = await this.pool.query(
      `SELECT COALESCE(MAX(step_number), 0) + 1 AS next_step
       FROM agent_steps
       WHERE agent_run_id = $1`,
      [agentRun.id]
    );

    const stepNumber =
      Number(result.rows[0]?.next_step) || 1;

    const inserted = await this.pool.query(
      `INSERT INTO agent_steps
        (
          agent_run_id,
          step_number,
          phase,
          description,
          status,
          started_at
        )
       VALUES
        (
          $1,
          $2,
          $3,
          $4,
          'running',
          CURRENT_TIMESTAMP
        )
       RETURNING *`,
      [
        agentRun.id,
        stepNumber,
        safeText(phase, 40),
        safeText(description, 1000)
      ]
    );

    return inserted.rows[0];
  }

  async finishAgentStep(stepId, status, output = {}, error = null) {
    await this.pool.query(
      `UPDATE agent_steps
       SET
         status = $2,
         output = $3::jsonb,
         error = $4,
         completed_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [
        stepId,
        safeText(status, 40).toLowerCase(),
        safeJson(output),
        error ? safeText(error, 2000) : null
      ]
    );
  }

  async finishTaskRun(taskRunId, status, output = {}, error = null) {
    await this.pool.query(
      `UPDATE task_runs
       SET
         status = $2,
         output = $3::jsonb,
         error = $4,
         completed_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [
        taskRunId,
        safeText(status, 40).toLowerCase(),
        safeJson(output),
        error ? safeText(error, 4000) : null
      ]
    );
  }

  async finishAgentRun(agentRunId, status, result = null, error = null) {
    await this.pool.query(
      `UPDATE agent_runs
       SET
         status = $2,
         result = $3,
         error = $4,
         completed_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [
        agentRunId,
        safeText(status, 40).toLowerCase(),
        result === null ? null : safeText(result, 50000),
        error ? safeText(error, 4000) : null
      ]
    );
  }

  async refreshTaskLease(taskId) {
    const result = await this.pool.query(
      `UPDATE tasks
       SET locked_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
         AND worker_id = $2
         AND status IN ('RUNNING', 'VERIFYING', 'REPAIRING')
       RETURNING id`,
      [taskId, this.workerId]
    );
    return Boolean(result.rows?.length);
  }

  startTaskLeaseHeartbeat(taskId, controller = null) {
    let stopped = false;
    let inFlight = false;
    const timer = setInterval(async () => {
      if (stopped || inFlight) return;
      inFlight = true;
      try {
        const refreshed = await this.refreshTaskLease(taskId);
        if (!refreshed) {
          stopped = true;
          clearInterval(timer);
          controller?.abort(new Error("Task worker lease was lost."));
        }
      } catch (error) {
        // If the database cannot confirm lease ownership, fail closed. Continuing
        // an executor through an uncertain lease can duplicate external side
        // effects after another worker recovers and reclaims the task.
        stopped = true;
        clearInterval(timer);
        const leaseError = new Error(
          "Task worker lease could not be confirmed; execution stopped to prevent duplicate side effects."
        );
        leaseError.code = "TASK_INTERRUPTED";
        leaseError.cause = error;
        console.error("[TASK ENGINE] Lease heartbeat failed; aborting unconfirmed execution:", error?.message || error);
        controller?.abort(leaseError);
      } finally {
        inFlight = false;
      }
    }, this.leaseHeartbeatIntervalMs);
    if (typeof timer.unref === "function") timer.unref();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }

  async assertTaskStillOwned(taskId) {
    const result = await this.pool.query(
      `SELECT status, worker_id
       FROM tasks
       WHERE id = $1
       LIMIT 1`,
      [taskId]
    );

    const current = result.rows[0];
    const activeStatuses = new Set([
      TASK_STATES.RUNNING,
      TASK_STATES.VERIFYING,
      TASK_STATES.REPAIRING
    ]);

    if (
      !current ||
      !activeStatuses.has(current.status) ||
      current.worker_id !== this.workerId
    ) {
      const error = new Error(
        "Task execution was interrupted because it was cancelled, paused, or reassigned."
      );
      error.code = "TASK_INTERRUPTED";
      throw error;
    }

    return current;
  }

  async executeClaimedTask(task) {
    const controller = new AbortController();
    const taskKey = String(task.id);
    this.activeTaskControllers.set(taskKey, controller);
    const stopLeaseHeartbeat = this.startTaskLeaseHeartbeat(task.id, controller);
    const deadlinePolicy = task.metadata?.lifecycleControls?.deadlinePolicy || {};
    let deadlineTimer = null;
    if (deadlinePolicy.timeoutMs !== null && deadlinePolicy.timeoutMs !== undefined && Number.isFinite(Number(deadlinePolicy.timeoutMs))) {
      if (Number(deadlinePolicy.timeoutMs) <= 0) {
        const expired = new Error("Task execution deadline has already expired.");
        expired.code = "TASK_DEADLINE_EXCEEDED";
        controller.abort(expired);
      } else {
        deadlineTimer = setTimeout(() => {
          const expired = new Error("Task execution deadline exceeded.");
          expired.code = "TASK_DEADLINE_EXCEEDED";
          controller.abort(expired);
        }, Math.min(86400000, Number(deadlinePolicy.timeoutMs)));
        if (typeof deadlineTimer.unref === "function") deadlineTimer.unref();
      }
    }
    let taskRun = null;
    let agentRun = null;
    let executionStep = null;
    let stagedCandidateId = null;

    try {
      const approvalGate = await this.pool.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status='approved' AND expires_at>CURRENT_TIMESTAMP)::int AS approved
         FROM task_approval_requests WHERE task_id=$1 AND user_id=$2`,
        [task.id, task.user_id]
      );
      const approvalTotal = Number(approvalGate.rows?.[0]?.total || 0);
      const approvalApproved = Number(approvalGate.rows?.[0]?.approved || 0);
      if (approvalTotal > 0 && approvalApproved < approvalTotal) {
        await this.pool.query(
          `UPDATE tasks SET status=$3, worker_id=NULL, locked_at=NULL,
             progress_message='Waiting for the required task approvals.', updated_at=CURRENT_TIMESTAMP
           WHERE id=$1 AND user_id=$2 AND worker_id=$4 AND status=$5`,
          [task.id, task.user_id, TASK_STATES.WAITING_FOR_USER, this.workerId, TASK_STATES.RUNNING]
        );
        await this.recordLifecycleEvent({
          eventType: 'task.approval_required', taskId: task.id, userId: task.user_id,
          actorType: 'worker', outcome: 'blocked',
          details: { required: approvalTotal, approved: approvalApproved }
        });
        return;
      }

      // Persist visible progress before creating run/agent records. If the
      // database rejects a run insert, the user must still see the real error
      // instead of a task stuck at 0% with only "Worker claimed task".
      await this.updateProgress(task.id, {
        progress: 5,
        message: "Worker claimed task; initializing execution records.",
        checkpoint: {
          phase: "INITIALIZE",
          workerId: this.workerId,
          taskRunId: null,
          agentRunId: null
        }
      });

      taskRun = await this.createTaskRun(task);
      agentRun = await this.createAgentRun(task, taskRun);

      executionStep = await this.createAgentStep(
        agentRun,
        "EXECUTE",
        "Execute the task through the approved IRHCF orchestrator."
      );

      await this.updateProgress(task.id, {
        progress: 15,
        message: "Task execution started.",
        checkpoint: {
          phase: "EXECUTE",
          workerId: this.workerId,
          taskRunId: taskRun.id,
          agentRunId: agentRun.id
        }
      });

      if (!this.executor) {
        const error = new Error(
          "No task executor is configured."
        );
        error.code = "TASK_EXECUTOR_UNAVAILABLE";
        throw error;
      }

      let executionResult;
      try {
        executionResult = await this.executor({
          task: task.task,
          userId: task.user_id,
          sessionId: task.session_id,
          taskId: task.id,
          taskRunId: taskRun.id,
          checkpoint: task.checkpoint || {},
          metadata: task.metadata || {},
          capabilityPlan: task.metadata?.requestCapabilityPlan || null,
          // Agent routing, capabilities, and ordered plan from the pure
          // orchestrator are supplied as context, never as authorization.
          taskAnalysis: task.metadata?.taskAnalysis || null,
          // Expose the lossless checklist directly while preserving the full
          // original request in metadata for downstream agents.
          requirementManifest: task.metadata?.userRequirementManifest || null,
          signal: controller.signal,
          updateProgress: async (update) =>
            this.updateProgress(task.id, update)
        });
        if (controller.signal.aborted) throw controller.signal.reason || new Error("Task execution interrupted.");
      } catch (executionError) {
        if (executionError?.code === "TASK_DEADLINE_EXCEEDED") throw executionError;
        // Deterministic website scaffolding is safe to complete locally when
        // every AI provider fails. Never disguise the provider failure: attach
        // its code/message and mark that the verified fallback was used.
        const artifactTaskText = String(task.metadata?.requestedTask || task.metadata?.originalUserRequest || task.task || "");
        const expectedArtifacts = requestedArtifacts(artifactTaskText);
        const isWebsiteBundle = expectedArtifacts.length > 1 &&
          expectedArtifacts.some(item => item.name === "index.html") &&
          expectedArtifacts.some(item => item.name === "style.css") &&
          expectedArtifacts.some(item => item.name === "script.js");
        if (!isWebsiteBundle) throw executionError;

        const taskAction = buildTaskArtifacts({
          task: artifactTaskText,
          taskId: task.id,
          result: {
            success: false,
            error: {
              code: executionError?.code || "AI_EXECUTION_FAILED",
              message: String(executionError?.message || executionError || "AI execution failed").slice(0, 500)
            }
          }
        });
        if (taskAction.verified !== true || !Array.isArray(taskAction.artifacts) ||
            taskAction.artifacts.length !== expectedArtifacts.length) {
          const fallbackError = new Error(taskAction.error || "Local website fallback failed verification.");
          fallbackError.code = "TASK_ARTIFACT_VERIFICATION_FAILED";
          fallbackError.taskAction = taskAction;
          throw fallbackError;
        }
        executionResult = {
          success: true,
          response: "AI providers failed before generating website files. A local starter website was generated; files passed static content checks only. Runtime behavior, backend, security, and payment integration are not verified, so this is not production-ready.",
          taskAction,
          providerFailure: {
            code: executionError?.code || "AI_EXECUTION_FAILED",
            message: String(executionError?.message || executionError || "AI execution failed").slice(0, 500)
          },
          fallbackUsed: true
        };
        await this.updateProgress(task.id, {
          progress: 62,
          message: "AI providers failed; a local website starter was generated and verified. Provider failure is recorded.",
          checkpoint: {
            phase: "LOCAL_ARTIFACT_FALLBACK",
            fallbackUsed: true,
            providerFailure: executionResult.providerFailure,
            expectedFiles: taskAction.expectedFiles
          }
        });
      }

      // A website build is not complete just because the agent returned a text
      // brief. Require the full verified file bundle; when AI output is a plan,
      // specialist brief, partial code, or provider failure, build a local starter
      // site instead of retrying forever with no downloadable files.
      {
        const artifactTaskText = String(task.metadata?.requestedTask || task.metadata?.originalUserRequest || task.task || "");
        const expectedArtifacts = requestedArtifacts(artifactTaskText);
        const isWebsiteBundle = expectedArtifacts.length > 1 &&
          expectedArtifacts.some(item => item.name === "index.html") &&
          expectedArtifacts.some(item => item.name === "style.css") &&
          expectedArtifacts.some(item => item.name === "script.js");
        if (isWebsiteBundle) {
          const hasVerifiedBundle = executionResult?.taskAction?.verified === true &&
            Array.isArray(executionResult.taskAction.artifacts) &&
            executionResult.taskAction.artifacts.length === expectedArtifacts.length &&
            executionResult.taskAction.artifacts.every(item => item?.verified === true && typeof item.content === "string" && item.content.trim());
          if (!hasVerifiedBundle) {
            const providerFailure = {
              code: executionResult?.code || executionResult?.error?.code || "AI_OUTPUT_INCOMPLETE",
              message: String(executionResult?.error?.message || executionResult?.error || "The agent did not return a complete, verified website file bundle.").slice(0, 500)
            };
            let taskAction = buildTaskArtifacts({
              task: artifactTaskText,
              taskId: task.id,
              result: executionResult
            });
            if (taskAction.verified !== true || taskAction.artifacts?.length !== expectedArtifacts.length) {
              taskAction = buildTaskArtifacts({
                task: artifactTaskText,
                taskId: task.id,
                result: { success: false, error: providerFailure }
              });
            }
            if (taskAction.verified === true && taskAction.artifacts?.length === expectedArtifacts.length) {
              const fallbackUsed = taskAction.fallbackUsed === true || executionResult?.success === false;
              executionResult = {
                success: true,
                response: fallbackUsed
                  ? "The agent did not produce a complete website bundle, so a local starter website was generated and every file passed verification."
                  : "The website files were generated and verified.",
                taskAction,
                ...(fallbackUsed ? { providerFailure, fallbackUsed: true } : {})
              };
              await this.updateProgress(task.id, {
                progress: 62,
                message: fallbackUsed
                  ? "Agent output was incomplete; local website files were generated and verified."
                  : "Website files were verified; preparing delivery.",
                checkpoint: {
                  phase: fallbackUsed ? "LOCAL_ARTIFACT_FALLBACK" : "ARTIFACT_VERIFICATION",
                  fallbackUsed,
                  ...(fallbackUsed ? { providerFailure } : {}),
                  expectedFiles: taskAction.expectedFiles
                }
              });
            } else {
              const fallbackError = new Error(taskAction.error || "Website files failed verification.");
              fallbackError.code = "TASK_ARTIFACT_VERIFICATION_FAILED";
              fallbackError.taskAction = taskAction;
              throw fallbackError;
            }
          }
        }
      }

      // Software Factory patches are accepted only as an explicit structured manifest.
      // The candidate service rechecks every base fingerprint and stages changes outside
      // the repository. It never executes generated code or mutates production.
      if (isSoftwareFactoryMetadata(task.metadata || {})) {
        if (!executionResult || typeof executionResult !== "object" || Array.isArray(executionResult)) {
          executionResult = { success: true, response: typeof executionResult === "string" ? executionResult : "" };
        }
        await this.assertTaskStillOwned(task.id);
        const candidate = await this.softwareFactoryCandidateService.prepare({
          taskId: task.id,
          metadata: task.metadata || {},
          result: executionResult || {},
          signal: controller.signal
        });
        if (candidate) {
          if (candidate.status === "staged_for_review" && candidate.candidateId) {
            stagedCandidateId = candidate.candidateId;
          }
          let candidateValidation = null;
          let candidatePublication = null;
          if (candidate.status === "staged_for_review" && typeof this.softwareFactoryCandidateService.validate === "function") {
            candidateValidation = await this.softwareFactoryCandidateService.validate(candidate, { signal: controller.signal });
            candidate.validation = candidateValidation;
            if (candidate.artifact) {
              candidate.artifact.verification = candidateValidation.status === "passed"
                ? "Structured manifest and source hashes passed; all included test suites passed in an attested isolated sandbox. Human review, security review and explicit promotion are still required."
                : "Structured manifest and source hashes passed; isolated test status: " + String(candidateValidation.status || "unknown") + ". " + String(candidateValidation.reason || "No test pass is claimed.").slice(0, 300);
            }
            if (candidateValidation.status === "failed" || candidateValidation.status === "static_failed") {
              executionResult.success = false;
              executionResult.error = {
                code: candidateValidation.code || "SF_SANDBOX_TESTS_FAILED",
                message: String(candidateValidation.reason || "Isolated candidate tests failed.").slice(0, 500)
              };
            }
          }
          if (candidate.status === "staged_for_review" &&
              candidateValidation?.staticChecksExecuted === true &&
              ["passed", "static_checks_passed_sandbox_blocked"].includes(candidateValidation.status) &&
              this.softwareFactoryCandidatePublisher) {
            try {
              candidatePublication = await this.softwareFactoryCandidatePublisher.publish({
                taskId: task.id,
                metadata: task.metadata || {},
                candidate,
                validation: candidateValidation,
                signal: controller.signal
              });
            } catch (publicationError) {
              candidatePublication = {
                status: "blocked",
                code: publicationError?.code || "SF_CANDIDATE_PUBLISH_FAILED",
                reason: String(publicationError?.message || publicationError).slice(0, 500),
                merged: false,
                deployed: false
              };
            }
          }
          const visibleCandidateStatus = candidateValidation?.status === "passed"
            ? "tests_passed_review_required"
            : candidateValidation?.status === "failed"
              ? "tests_failed"
              : candidateValidation?.status === "static_checks_passed_sandbox_blocked"
                ? "static_checks_passed_review_required"
                : candidateValidation?.status === "static_failed"
                  ? "static_checks_failed"
                  : candidateValidation?.status === "blocked"
                    ? "validation_blocked"
                    : candidateValidation?.status === "not_run"
                      ? "static_checks_passed_tests_not_run"
                      : candidateValidation?.status === "cancelled"
                        ? "validation_cancelled"
                        : candidate.status;
          executionResult.softwareFactoryCandidate = {
            status: visibleCandidateStatus,
            validation: candidateValidation ? {
              status: candidateValidation.status,
              code: candidateValidation.code || null,
              reason: candidateValidation.reason || null,
              staticChecksExecuted: candidateValidation.staticChecksExecuted === true,
              syntaxChecked: candidateValidation.syntaxChecked || [],
              sandboxAttempted: candidateValidation.sandboxAttempted === true,
              sandboxExecuted: candidateValidation.sandboxExecuted === true,
              testsExecuted: candidateValidation.testsExecuted === true,
              results: (candidateValidation.results || []).map(item => ({
                command: item.command, passed: item.passed === true, exitCode: item.exitCode,
                durationMs: item.durationMs, isolation: item.isolation, runnerId: item.runnerId
              }))
            } : null,
            candidateId: candidate.candidateId || null,
            code: candidate.code || null,
            reason: candidate.reason || null,
            baseFileCount: candidate.baseFileCount || 0,
            changedFileCount: candidate.changedFileCount || 0,
            totalBytes: candidate.totalBytes || 0,
            files: candidate.files || [],
            publication: candidatePublication,
            productionRepositoryModified: false,
            sandboxExecuted: candidateValidation?.sandboxExecuted === true,
            testsExecuted: candidateValidation?.testsExecuted === true
          };
          if (candidate.artifact || candidateValidation) {
            executionResult.taskAction = executionResult.taskAction || { required: false, artifacts: [] };
            executionResult.taskAction.artifacts = Array.isArray(executionResult.taskAction.artifacts)
              ? executionResult.taskAction.artifacts
              : [];
            if (candidate.artifact) executionResult.taskAction.artifacts.push(candidate.artifact);
            if (candidateValidation) {
              const validationArtifact = JSON.stringify({
                taskId: String(task.id),
                candidateId: candidate.candidateId || null,
                status: candidateValidation.status,
                code: candidateValidation.code || null,
                reason: candidateValidation.reason || null,
                sandboxAttempted: candidateValidation.sandboxAttempted === true,
                sandboxExecuted: candidateValidation.sandboxExecuted === true,
                testsExecuted: candidateValidation.testsExecuted === true,
                staticChecksExecuted: candidateValidation.staticChecksExecuted === true,
                syntaxChecked: candidateValidation.syntaxChecked || [],
                sourceFileCount: candidateValidation.sourceFileCount || candidate.files?.length || 0,
                results: (candidateValidation.results || []).map(item => ({
                  command: item.command, passed: item.passed === true, exitCode: item.exitCode,
                  durationMs: item.durationMs, isolation: item.isolation, runnerId: item.runnerId,
                  stdout: String(item.stdout || "").slice(0, 3000),
                  stderr: String(item.stderr || "").slice(0, 3000)
                }))
              }, null, 2) + "\n";
              executionResult.taskAction.artifacts.push({
                name: "irhcf-candidate-validation.json",
                mimeType: "application/json",
                content: validationArtifact,
                bytes: Buffer.byteLength(validationArtifact, "utf8"),
                verified: true,
                verification: "Host-generated validation report. Read its status field; this report does not imply production readiness or promotion."
              });
            }
          }
          await this.updateProgress(task.id, {
            progress: 66,
            message: candidatePublication?.status === "draft_pr_created"
              ? "Software Factory candidate was staged and opened as a draft pull request; GitHub CI and human review are required before promotion."
              : candidateValidation?.status === "passed"
                ? "Software Factory candidate tests passed in an attested isolated sandbox; human review is still required."
              : candidateValidation?.status === "failed"
                ? "Software Factory candidate tests failed; the task will enter the bounded repair and re-test flow."
                : candidateValidation?.status === "static_checks_passed_sandbox_blocked"
                  ? "Software Factory static checks passed, but isolated tests remain disabled because no zero-cost sandbox is available."
                  : candidateValidation?.status === "static_failed"
                    ? "Software Factory static syntax validation failed; the task will enter the bounded repair and re-check flow."
                    : candidateValidation?.status === "blocked"
                      ? "Software Factory staged a candidate, but sandbox validation is blocked; no test pass is claimed."
                      : candidateValidation?.status === "not_run"
                    ? "Software Factory staged a candidate, but no recognized test files were included; no test pass is claimed."
                    : candidate.status === "staged_for_review"
                      ? "Software Factory created an isolated, hash-verified candidate patch; execution and tests are still pending."
                      : candidate.status === "rejected"
                        ? "Software Factory rejected the candidate patch; the repository was left unchanged."
                        : "Software Factory response did not include a structured candidate patch manifest.",
            checkpoint: {
              phase: "SOFTWARE_FACTORY_CANDIDATE",
              candidateStatus: visibleCandidateStatus,
              candidateId: candidate.candidateId || null,
              validationStatus: candidateValidation?.status || "not_run",
              staticChecksExecuted: candidateValidation?.staticChecksExecuted === true,
              syntaxChecked: candidateValidation?.syntaxChecked || [],
              productionRepositoryModified: false,
              sandboxExecuted: candidateValidation?.sandboxExecuted === true,
              testsExecuted: candidateValidation?.testsExecuted === true
            }
          });
        }
      }

      // Cancellation or pause may happen while the executor is running.
      await this.assertTaskStillOwned(task.id);

      await this.finishAgentStep(
        executionStep.id,
        "completed",
        executionResult || {}
      );

      await this.updateProgress(task.id, {
        progress: 70,
        message: "Execution finished; verifying result.",
        checkpoint: {
          phase: "VERIFY",
          execution: {
            success: executionResult?.success !== false,
            code: executionResult?.code || null,
            taskAction: executionResult?.taskAction ? {
              required: Boolean(executionResult.taskAction.required),
              verified: executionResult.taskAction.verified === true,
              expectedFiles: executionResult.taskAction.expectedFiles || [],
              artifacts: (executionResult.taskAction.artifacts || []).map(({ name, mimeType, bytes, verified, verification, downloadUrl }) => ({
                name, mimeType, bytes, verified, verification, downloadUrl
              })),
              error: executionResult.taskAction.error || null
            } : null
          }
        }
      });

      const verifying = await this.pool.query(
        `UPDATE tasks
         SET status = $2, updated_at = CURRENT_TIMESTAMP
         WHERE id = $1
           AND status = $3
           AND worker_id = $4
         RETURNING id`,
        [
          task.id,
          TASK_STATES.VERIFYING,
          TASK_STATES.RUNNING,
          this.workerId
        ]
      );

      if (!verifying.rows.length) {
        const interrupted = new Error(
          "Task state changed before verification could start."
        );
        interrupted.code = "TASK_INTERRUPTED";
        throw interrupted;
      }

      const verifyStep = await this.createAgentStep(
        agentRun,
        "VERIFY",
        "Verify the produced result before completion."
      );

      let verification = {
        verified: false,
        reason: "No custom verifier is configured; refusing to mark the task complete."
      };

      if (this.verifier) {
        verification = await this.verifier({
          task,
          result: executionResult,
          signal: controller.signal
        });
      }

      if (!verification?.verified) {
        const verificationError = new Error(
          safeText(
            verification?.reason ||
              "Task verification failed.",
            2000
          )
        );
        verificationError.code = "TASK_VERIFICATION_FAILED";

        await this.finishAgentStep(
          verifyStep.id,
          "failed",
          verification || {},
          verificationError.message
        );

        throw verificationError;
      }

      // Independent deterministic quality review runs after the configured
      // verifier and before any result/artifact is committed as COMPLETED.
      const qualityGuardian = reviewTaskQuality({
        task,
        result: executionResult,
        verification
      });
      if (!qualityGuardian.passed) {
        const qualityError = new Error(
          "Quality Guardian rejected the result: " + qualityGuardian.failures.join(", ")
        );
        qualityError.code = "TASK_QUALITY_GUARDIAN_REJECTED";
        await this.finishAgentStep(
          verifyStep.id,
          "failed",
          qualityGuardian,
          qualityError.message
        );
        throw qualityError;
      }
      verification = {
        ...(verification && typeof verification === "object" ? verification : { verified: true }),
        qualityGuardian
      };

      await this.assertTaskStillOwned(task.id);

      await this.finishAgentStep(
        verifyStep.id,
        "completed",
        verification
      );

      // Persist verified files independently of the task JSON payload before committing completion.
      const savedArtifactCount = await this.saveTaskArtifacts(task, executionResult);
      if (stagedCandidateId && savedArtifactCount > 0) {
        try {
          await this.softwareFactoryCandidateService.discard(stagedCandidateId);
          stagedCandidateId = null;
        } catch (cleanupError) {
          console.warn("[SOFTWARE FACTORY] Could not clean a persisted candidate workspace:", cleanupError?.code || "CANDIDATE_CLEANUP_FAILED");
        }
      }

      const completed = await this.pool.query(
        `UPDATE tasks
         SET
           status = $2,
           progress = 100,
           progress_message = $3,
           result = $4,
           error = NULL,
           worker_id = NULL,
           locked_at = NULL,
           completed_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
         WHERE id = $1
           AND status = $5
           AND worker_id = $6
         RETURNING *`,
        [
          task.id,
          TASK_STATES.COMPLETED,
          (executionResult?.taskAction?.verificationLevel === "static-content" || executionResult?.taskAction?.productionReady === false)
            ? "Starter files generated; static content checks passed only. Runtime behavior and production readiness are not verified."
            : "Task completed and verified.",
          safeText(
            typeof executionResult === "string"
              ? executionResult
              : JSON.stringify(executionResult),
            2500000
          ),
          TASK_STATES.VERIFYING,
          this.workerId
        ]
      );

      if (!completed.rows.length) {
        const interrupted = new Error(
          "Task state changed before completion could be committed."
        );
        interrupted.code = "TASK_INTERRUPTED";
        throw interrupted;
      }
      await this.recordLifecycleEvent({
        eventType: "task.completed", taskId: task.id, userId: task.user_id,
        actorType: "worker", outcome: "verified",
        details: { status: completed.rows[0].status, verificationPassed: true }
      });

      await this.finishTaskRun(
        taskRun.id,
        "completed",
        {
          result: executionResult,
          verification
        }
      );

      await this.finishAgentRun(
        agentRun.id,
        "completed",
        typeof executionResult === "string"
          ? executionResult
          : JSON.stringify(executionResult)
      );

      return completed.rows[0];
    } catch (error) {
      if (stagedCandidateId) {
        try {
          await this.softwareFactoryCandidateService.discard(stagedCandidateId);
        } catch (cleanupError) {
          console.warn("[SOFTWARE FACTORY] Candidate workspace cleanup failed:", cleanupError?.code || "CANDIDATE_CLEANUP_FAILED");
        }
        stagedCandidateId = null;
      }
      const message = safeText(
        error?.message || String(error),
        4000
      );

      if (error?.code === "TASK_INTERRUPTED") {
        // A pause, cancellation, lease loss, or shutdown is not an execution
        // failure. Close the audit records with explicit interruption states
        // so the activity timeline cannot show a phantom running agent.
        if (executionStep) {
          await this.finishAgentStep(
            executionStep.id,
            "skipped",
            { interrupted: true },
            message
          ).catch(() => {});
        }
        if (taskRun) {
          await this.finishTaskRun(
            taskRun.id,
            "interrupted",
            { interrupted: true },
            message
          ).catch(() => {});
        }
        if (agentRun) {
          await this.finishAgentRun(
            agentRun.id,
            "interrupted",
            null,
            message
          ).catch(() => {});
        }
        // Preserve the user-directed task state; do not retry or requeue.
        return this.getTask(task.id, task.user_id);
      }

      if (executionStep) {
        await this.finishAgentStep(
          executionStep.id,
          "failed",
          {},
          message
        ).catch(() => {});
      }

      if (taskRun) {
        await this.finishTaskRun(
          taskRun.id,
          "failed",
          {},
          message
        ).catch(() => {});
      }

      if (agentRun) {
        await this.finishAgentRun(
          agentRun.id,
          "failed",
          null,
          message
        ).catch(() => {});
      }

      return this.handleTaskFailure(task, message);
    } finally {
      stopLeaseHeartbeat();
      if (deadlineTimer) clearTimeout(deadlineTimer);
      if (this.activeTaskControllers.get(taskKey) === controller) {
        this.activeTaskControllers.delete(taskKey);
      }
    }
  }

  async handleTaskFailure(task, message) {
    const attempts = Number(task.attempts) || 0;
    const maxAttempts =
      Number(task.max_attempts) || this.defaultMaxAttempts;

    // Only the worker that still owns an active task may initiate repair or
    // mark it failed. Keep worker_id while REPAIRING so the same ownership
    // token protects the asynchronous repair callback and its final write.
    if (attempts < maxAttempts) {
      const repairing = await this.pool.query(
        `UPDATE tasks
         SET
           status = $2,
           progress_message = $3,
           error = $4,
           updated_at = CURRENT_TIMESTAMP
         WHERE id = $1
           AND worker_id = $5
           AND status IN ('RUNNING', 'VERIFYING')
         RETURNING id`,
        [
          task.id,
          TASK_STATES.REPAIRING,
          "Repair/retry cycle started.",
          message,
          this.workerId
        ]
      );

      if (!repairing.rows?.length) {
        // The task was paused, cancelled, completed, or reassigned while the
        // failing worker was unwinding. Never resurrect or overwrite it.
        return this.getTask(task.id, task.user_id);
      }

      let repairResult;
      try {
        repairResult = this.repairer
          ? await this.repairer({
              task,
              error: message,
              attempt: attempts,
              signal: this.activeTaskControllers.get(String(task.id))?.signal
            })
          : {
              repaired: false,
              strategy: "controlled_retry",
              reason: "No specialized repairer is registered; retrying through the same verified executor."
            };
      } catch (repairError) {
        message = safeText(
          repairError?.message || String(repairError),
          4000
        );
      }

      if (repairResult !== undefined) {
        const queued = await this.pool.query(
          `UPDATE tasks
           SET
             status = $2,
             checkpoint = COALESCE(checkpoint, '{}'::jsonb) || $3::jsonb,
             progress_message = $4,
             worker_id = NULL,
             locked_at = NULL,
             next_run_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
           WHERE id = $1
             AND worker_id = $5
             AND status = 'REPAIRING'
           RETURNING *`,
          [
            task.id,
            repairResult?.waitForUser
              ? TASK_STATES.WAITING_FOR_USER
              : TASK_STATES.PLANNED,
            safeJson({
              repair: repairResult || {},
              repairedAt: nowIso()
            }),
            repairResult?.waitForUser
              ? "Waiting for user input."
              : repairResult?.repaired === true
                ? "Repair step reported success; task queued for verification."
                : "Retry prepared; task queued for retest. The root cause is not yet confirmed fixed.",
            this.workerId
          ]
        );

        return queued.rows?.[0] || this.getTask(task.id, task.user_id);
      }
    }

    const failed = await this.pool.query(
      `UPDATE tasks
       SET
         status = $2,
         error = $3,
         progress_message = $4,
         progress = GREATEST(COALESCE(progress, 0), 5),
         metadata = COALESCE(metadata, '{}'::jsonb) || $5::jsonb,
         worker_id = NULL,
         locked_at = NULL,
         completed_at = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
         AND worker_id = $6
         AND status IN ('RUNNING', 'VERIFYING', 'REPAIRING')
       RETURNING *`,
      [
        task.id,
        TASK_STATES.FAILED,
        message,
        `Failed during attempt ${attempts} of ${maxAttempts}: ${message}`,
        safeJson({
          failure: {
            message,
            attempts,
            maxAttempts,
            failedAt: nowIso(),
            phase: task?.checkpoint?.phase || "INITIALIZE"
          }
        }),
        this.workerId
      ]
    );

    if (failed.rows?.[0]) {
      await this.recordLifecycleEvent({
        eventType: "task.failed", taskId: task.id, userId: task.user_id,
        actorType: "worker", outcome: "failed",
        details: { status: failed.rows[0].status, attempts, maxAttempts, errorCode: error?.code || "TASK_FAILED" }
      });
    }
    return failed.rows?.[0] || this.getTask(task.id, task.user_id);
  }

  async recoverStaleTasks() {
    const result = await this.pool.query(
      `UPDATE tasks
       SET
         status = CASE WHEN attempts >= max_attempts THEN $6 ELSE $1 END,
         worker_id = NULL,
         locked_at = NULL,
         progress_message = CASE
           WHEN attempts >= max_attempts
             THEN 'Worker lease expired; maximum attempts reached. Task failed.'
           ELSE 'Recovered stale worker lease; queued for retry.'
         END,
         next_run_at = CASE
           WHEN attempts >= max_attempts THEN NULL
           ELSE CURRENT_TIMESTAMP
         END,
         completed_at = CASE
           WHEN attempts >= max_attempts THEN CURRENT_TIMESTAMP
           ELSE completed_at
         END,
         updated_at = CURRENT_TIMESTAMP
       WHERE status IN ($2, $4, $5)
         AND locked_at IS NOT NULL
         AND locked_at < CURRENT_TIMESTAMP - ($3 * INTERVAL '1 millisecond')
       RETURNING id, status`,
      [
        TASK_STATES.PLANNED,
        TASK_STATES.RUNNING,
        this.lockTimeoutMs,
        TASK_STATES.VERIFYING,
        TASK_STATES.REPAIRING,
        TASK_STATES.FAILED
      ]
    );

    const recoveredIds = (result.rows || [])
      .map(row => Number(row.id))
      .filter(id => Number.isInteger(id) && id > 0);

    // A worker can die after creating run records but before closing them.
    // Mark those records as interrupted so dashboards do not show phantom
    // active agents while the task itself is queued for a controlled retry.
    if (recoveredIds.length) {
      const ids = recoveredIds;
      const reason = "Worker lease expired; task queued for retry.";

      await this.pool.query(
        `UPDATE task_runs
         SET status = 'failed',
             error = $2,
             completed_at = CURRENT_TIMESTAMP
         WHERE task_id = ANY($1::int[])
           AND status = 'started'`,
        [ids, reason]
      );

      await this.pool.query(
        `UPDATE agent_steps
         SET status = 'failed',
             error = $2,
             completed_at = CURRENT_TIMESTAMP
         WHERE status = 'running'
           AND agent_run_id IN (
             SELECT id FROM agent_runs WHERE task_id = ANY($1::int[])
           )`,
        [ids, reason]
      );

      await this.pool.query(
        `UPDATE agent_runs
         SET status = 'failed',
             error = $2,
             completed_at = CURRENT_TIMESTAMP
         WHERE task_id = ANY($1::int[])
           AND status IN ('planning', 'executing', 'testing', 'repairing', 'verifying')`,
        [ids, reason]
      );
    }

    return Number(result.rowCount ?? recoveredIds.length);
  }

  async tick() {
    // setInterval can fire again while a slow database recovery/claim cycle is
    // still running. Serialize polling so concurrent ticks cannot each observe
    // spare capacity and collectively exceed maxConcurrency.
    if (!this.running || this.tickInProgress) {
      return;
    }

    this.tickInProgress = true;
    try {
      await this.recoverStaleTasks();

      while (
        this.running &&
        this.activeRuns < this.maxConcurrency
      ) {
        const task = await this.claimNextTask();

        if (!task) {
          break;
        }

        this.activeRuns += 1;

        this.executeClaimedTask(task)
          .catch((error) => {
            console.error(
              "[TASK ENGINE] Worker execution failure:",
              error
            );
          })
          .finally(() => {
            this.activeRuns -= 1;
          });
      }
    } finally {
      this.tickInProgress = false;
    }
  }

  start() {
    if (this.running) {
      return this;
    }

    this.running = true;

    this.timer = setInterval(
      () => {
        this.tick().catch((error) => {
          console.error(
            "[TASK ENGINE] Worker tick failure:",
            error
          );
        });
      },
      this.pollIntervalMs
    );

    if (typeof this.timer.unref === "function") {
      this.timer.unref();
    }

    this.tick().catch((error) => {
      console.error(
        "[TASK ENGINE] Initial worker tick failure:",
        error
      );
    });

    console.log(
      `[TASK ENGINE] Worker started: ${this.workerId}`
    );

    return this;
  }

  async stop({ gracePeriodMs = this.shutdownGracePeriodMs } = {}) {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    // Snapshot ownership before aborting. A controller disappearing from the
    // map means executeClaimedTask has completed its finally block and can no
    // longer perform task side effects.
    const stoppingTaskIds = [...this.activeTaskControllers.keys()];
    for (const controller of this.activeTaskControllers.values()) {
      const interruption = new Error("Task engine is shutting down.");
      interruption.code = "TASK_INTERRUPTED";
      controller.abort(interruption);
    }

    const deadline = Date.now() + Math.max(0, Math.min(120000, Number(gracePeriodMs) || 0));
    while (this.activeRuns > 0 && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, Math.min(50, Math.max(1, deadline - Date.now()))));
    }

    const stillExecuting = new Set(this.activeTaskControllers.keys());
    const safelyStoppedTaskIds = stoppingTaskIds.filter(id => !stillExecuting.has(id));
    const deferredRecoveryTaskIds = stoppingTaskIds.filter(id => stillExecuting.has(id));

    // Never release a lease while its executor may still cause external side
    // effects. Such work retains ownership until it unwinds or the process exits
    // and stale-lease recovery safely reclaims it after the timeout.
    if (safelyStoppedTaskIds.length) {
      await Promise.all(safelyStoppedTaskIds.map(async taskId => {
        try {
          await this.pool.query(
            `UPDATE tasks
             SET status = $1, worker_id = NULL, locked_at = NULL,
                 progress_message = $2, next_run_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $3 AND worker_id = $4
               AND status IN ('RUNNING', 'VERIFYING')
             RETURNING id`,
            [TASK_STATES.PLANNED, "Worker stopped; interrupted task safely returned to the queue.", taskId, this.workerId]
          );
        } catch (error) {
          console.error("[TASK ENGINE] Could not release completed task lease during shutdown:", error?.message || error);
        }
      }));
    }

    const drained = this.activeRuns === 0 && deferredRecoveryTaskIds.length === 0;
    console.log(`[TASK ENGINE] Worker stopped: ${this.workerId}; drained=${drained}; released=${safelyStoppedTaskIds.length}; deferred=${deferredRecoveryTaskIds.length}`);
    return {
      drained,
      releasedTaskIds: safelyStoppedTaskIds,
      deferredRecoveryTaskIds
    };
  }

  getRuntimeState() {
    return {
      workerId: this.workerId,
      running: this.running,
      activeRuns: this.activeRuns,
      maxConcurrency: this.maxConcurrency,
      pollIntervalMs: this.pollIntervalMs
    };
  }
}

function createTaskRouter({
  engine,
  authenticateToken
}) {
  if (!engine) {
    throw new Error("createTaskRouter requires an engine.");
  }

  if (typeof authenticateToken !== "function") {
    throw new Error(
      "createTaskRouter requires authenticateToken."
    );
  }

  const router = express.Router();

  router.post("/", authenticateToken, async (req, res) => {
    try {
      const taskText = req.body?.task || req.body?.message;
      let capabilityRegistry = [];
      if (engine.pool?.query) {
        try {
          const registryResult = await engine.pool.query(
            "SELECT name, enabled FROM capabilities ORDER BY name ASC"
          );
          capabilityRegistry = registryResult.rows || [];
        } catch (registryError) {
          // Capability preflight must never prevent a user task from being queued.
          console.warn("[TASK ENGINE] Capability preflight using built-in contract only:", registryError?.message || registryError);
        }
      }
      const capabilityPlan = buildRequestCapabilityPlan({
        task: taskText,
        registry: capabilityRegistry
      });
      const suppliedMetadata = req.body?.metadata && typeof req.body.metadata === "object" &&
        !Array.isArray(req.body.metadata) ? req.body.metadata : {};
      // Recompute security-sensitive analysis on the server. Never trust a
      // client-supplied taskAnalysis object to bypass clarification or policy.
      const taskAnalysis = analyzeTask(taskText, {
        userId: req.user.id,
        sessionId: req.body?.sessionId || null,
        chatProfile: suppliedMetadata.chatProfile || null
      });
      const clarification = taskAnalysis?.preflight?.clarification;
      if (clarification?.required === true) {
        return res.status(422).json({
          success: false,
          code: clarification.code || "TASK_CLARIFICATION_REQUIRED",
          error: "The task needs clarification before it can be queued.",
          clarification: {
            required: true,
            question: String(clarification.question || "Please clarify the requested task.").slice(0, 500)
          },
          taskCreated: false
        });
      }
      const created = await engine.createTask({
        userId: req.user.id,
        task: taskText,
        sessionId: req.body?.sessionId || null,
        priority: req.body?.priority,
        metadata: {
          ...suppliedMetadata,
          taskAnalysis,
          requestCapabilityPlan: capabilityPlan
        },
        maxAttempts: req.body?.maxAttempts,
        idempotencyKey: req.get("Idempotency-Key") || null
      });

      return res.status(201).json({
        success: true,
        task: created,
        capabilityPlan
      });
    } catch (error) {
      return res.status(400).json({
        success: false,
        error: safeText(error?.message || String(error), 1000),
        code: error?.code || "TASK_CREATE_FAILED"
      });
    }
  });

  router.get("/", authenticateToken, async (req, res) => {
    try {
      const tasks = await engine.listTasks(
        req.user.id,
        {
          status: req.query?.status,
          limit: req.query?.limit,
          offset: req.query?.offset
        }
      );

      return res.json({
        success: true,
        tasks
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: "Could not load tasks.",
        code: "TASK_LIST_FAILED"
      });
    }
  });

  // Account-scoped live activity feed. Do not return raw step inputs/outputs:
  // those payloads may contain prompts, attachments, or provider credentials.
  router.get("/:id/activity", authenticateToken, async (req, res) => {
    const taskId = Number(req.params.id);
    if (!Number.isSafeInteger(taskId) || taskId <= 0) {
      return res.status(400).json({ success: false, code: "TASK_ID_INVALID", error: "Invalid task id." });
    }

    try {
      const task = await engine.getTask(taskId, req.user.id);
      if (!task) {
        return res.status(404).json({ success: false, code: "TASK_NOT_FOUND", error: "Task not found." });
      }
      if (!engine.pool || typeof engine.pool.query !== "function") {
        return res.status(503).json({ success: false, code: "TASK_ACTIVITY_UNAVAILABLE", error: "Task activity storage is unavailable." });
      }

      const [taskRunsResult, agentsResult, stepsResult] = await Promise.all([
        engine.pool.query(
          `SELECT id, run_number, status, error, started_at, completed_at
           FROM task_runs WHERE task_id=$1 ORDER BY id DESC LIMIT 10`,
          [taskId]
        ),
        engine.pool.query(
          `SELECT id, goal, status, error, started_at, completed_at
           FROM agent_runs WHERE task_id=$1 AND user_id=$2
           ORDER BY id DESC LIMIT 50`,
          [taskId, req.user.id]
        ),
        engine.pool.query(
          `SELECT s.id, s.agent_run_id, s.step_number, s.phase, s.description,
                  s.status, s.error, s.started_at, s.completed_at
           FROM agent_steps s
           INNER JOIN agent_runs a ON a.id=s.agent_run_id
           WHERE a.task_id=$1 AND a.user_id=$2
           ORDER BY s.id ASC LIMIT 100`,
          [taskId, req.user.id]
        )
      ]);

      const redact = value => String(value || "")
        .replace(/Bearer\s+[^\s]+/gi, "Bearer [redacted]")
        .replace(/(?:sk-[A-Za-z0-9_-]{12,}|(?:api[_-]?key|token|secret)\s*[:=]\s*[^\s,;]+)/gi, "[redacted]")
        .slice(0, 1000);
      const agents = (agentsResult.rows || []).map(agent => ({
        id: agent.id,
        goal: String(agent.goal || "").slice(0, 240),
        status: agent.status,
        error: agent.error ? redact(agent.error) : null,
        startedAt: agent.started_at || null,
        completedAt: agent.completed_at || null,
        steps: (stepsResult.rows || [])
          .filter(step => Number(step.agent_run_id) === Number(agent.id))
          .map(step => ({
            id: step.id,
            number: step.step_number,
            phase: step.phase,
            description: String(step.description || "").slice(0, 500),
            status: step.status,
            error: step.error ? redact(step.error) : null,
            startedAt: step.started_at || null,
            completedAt: step.completed_at || null
          }))
      }));

      return res.json({
        success: true,
        activity: {
          taskId,
          status: task.status,
          progress: Number(task.progress) || 0,
          progressMessage: String(task.progress_message || "").slice(0, 500),
          updatedAt: task.updated_at || null,
          taskRuns: (taskRunsResult.rows || []).map(run => ({
            id: run.id,
            runNumber: run.run_number,
            status: run.status,
            error: run.error ? redact(run.error) : null,
            startedAt: run.started_at || null,
            completedAt: run.completed_at || null
          })),
          agents
        }
      });
    } catch (error) {
      console.error("[TASK ACTIVITY] Could not load account-scoped activity:", error?.message || error);
      return res.status(500).json({ success: false, code: "TASK_ACTIVITY_LOAD_FAILED", error: "Could not load task activity." });
    }
  });

  router.get("/:id/artifacts/:filename", authenticateToken, async (req, res) => {
    const taskId = Number(req.params.id);
    if (!Number.isInteger(taskId) || taskId <= 0) {
      return res.status(400).json({ success: false, code: "TASK_ID_INVALID", error: "Invalid task id." });
    }
    let task;
    try {
      task = await engine.getTask(taskId, req.user.id);
    } catch (error) {
      // Keep transient database failures from escaping an async Express 4
      // handler as unhandled rejections; do not leak storage details to clients.
      console.error("[TASK ARTIFACT] Could not load task for download:", error?.message || error);
      return res.status(500).json({
        success: false,
        code: "TASK_ARTIFACT_LOOKUP_FAILED",
        error: "Could not load this task's verified artifacts."
      });
    }
    if (!task) {
      return res.status(404).json({ success: false, code: "TASK_NOT_FOUND", error: "Task not found." });
    }
    let result;
    try {
      result = typeof task.result === "string" ? JSON.parse(task.result) : task.result;
    } catch {
      result = null;
    }
    const filename = String(req.params.filename || "");
    // Artifact downloads are only available after the task has committed its
    // verified result. Restrict names to a single safe filename component.
    if (task.status !== TASK_STATES.COMPLETED ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(filename) ||
        filename.includes("..")) {
      return res.status(404).json({ success: false, code: "TASK_ARTIFACT_NOT_FOUND", error: "Verified artifact not found." });
    }
    let artifact = null;
    if (typeof engine.getTaskArtifact === "function") {
      try {
        const stored = await engine.getTaskArtifact(taskId, req.user.id, filename);
        if (stored) {
          artifact = {
            name: stored.name,
            mimeType: stored.mime_type,
            content: stored.content,
            verified: stored.verified === true
          };
        }
      } catch (error) {
        console.error("[TASK ARTIFACT] Durable artifact lookup failed:", error?.message || error);
        return res.status(500).json({
          success: false,
          code: "TASK_ARTIFACT_STORAGE_FAILED",
          error: "Could not retrieve this verified artifact."
        });
      }
    }
    // Keep previously completed tasks downloadable during the storage migration.
    if (!artifact) {
      artifact = Array.isArray(result?.taskAction?.artifacts)
        ? result.taskAction.artifacts.find(item =>
            item?.name === filename &&
            item?.verified === true &&
            typeof item?.content === "string" &&
            item.content.length > 0)
        : null;
    }
    if (!artifact || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(String(artifact.name || ""))) {
      return res.status(404).json({ success: false, code: "TASK_ARTIFACT_NOT_FOUND", error: "Verified artifact not found." });
    }
    const requestedMimeType = String(artifact.mimeType || "");
    const safeMimeType = /^[a-z0-9!#$&^_.+-]+[/][a-z0-9!#$&^_.+-]+(;[ ]*charset=utf-8)?$/i.test(requestedMimeType)
      ? requestedMimeType
      : "application/octet-stream";
    const safeFilename = artifact.name;
    res.setHeader("Content-Type", safeMimeType);
    res.setHeader("Content-Disposition", 'attachment; filename="' + safeFilename + '"');
    res.setHeader("Content-Length", String(Buffer.byteLength(artifact.content, "utf8")));
    res.setHeader("Cache-Control", "private, no-store, max-age=0");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "sandbox");
    return res.status(200).send(Buffer.from(artifact.content, "utf8"));
  });

  router.get("/:id", authenticateToken, async (req, res) => {
    const taskId = Number(req.params.id);

    if (!Number.isInteger(taskId) || taskId <= 0) {
      return res.status(400).json({
        success: false,
        error: "Invalid task id.",
        code: "TASK_ID_INVALID"
      });
    }

    try {
      const task = await engine.getTask(taskId, req.user.id);
      if (!task) {
        return res.status(404).json({
          success: false,
          error: "Task not found.",
          code: "TASK_NOT_FOUND"
        });
      }
      return res.json({ success: true, task });
    } catch (error) {
      console.error("[TASK ROUTE] Could not load account-scoped task:", error?.message || error);
      return res.status(500).json({
        success: false,
        error: "Could not load task details.",
        code: "TASK_LOOKUP_FAILED"
      });
    }
  });

  router.post("/:id/revise", authenticateToken, async (req, res) => {
    const taskId = Number(req.params.id);
    const changes = safeText(req.body?.changes || req.body?.message, 4000);
    if (!Number.isInteger(taskId) || taskId <= 0) {
      return res.status(400).json({ success: false, code: "TASK_ID_INVALID", error: "Invalid task id." });
    }
    if (!changes) {
      return res.status(400).json({ success: false, code: "REVISION_REQUEST_REQUIRED", error: "Describe the changes you want made." });
    }

    try {
      const parent = await engine.getTask(taskId, req.user.id);
      if (!parent) {
        return res.status(404).json({ success: false, code: "TASK_NOT_FOUND", error: "Project task not found." });
      }
      let previousResult = parent.result;
      if (typeof previousResult === "string") {
        try { previousResult = JSON.parse(previousResult); } catch { previousResult = null; }
      }
      const artifacts = Array.isArray(previousResult?.taskAction?.artifacts)
        ? previousResult.taskAction.artifacts.filter(file =>
            file?.verified === true &&
            typeof file.name === "string" &&
            /^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/.test(file.name) &&
            !file.name.includes("..") &&
            typeof file.content === "string")
        : [];
      if (!artifacts.length) {
        return res.status(409).json({
          success: false,
          code: "VERIFIED_PROJECT_FILES_REQUIRED",
          error: "This task has no verified project files to revise. Generate and verify the project first."
        });
      }

      const projectBytes = artifacts.reduce((total, file) => total + Buffer.byteLength(file.content, "utf8"), 0);
      if (projectBytes > 70000) {
        return res.status(413).json({
          success: false,
          code: "PROJECT_REVISION_CONTEXT_TOO_LARGE",
          error: "The verified project is too large to safely include in one revision request. Split the changes into smaller steps."
        });
      }
      const fileNames = artifacts.map(file => file.name);
      const projectFiles = artifacts.map(file =>
        "===== EXISTING FILE: " + file.name + " =====\n" + file.content
      ).join("\n\n");
      const revisionPrompt = [
        "Revise the existing Nkwasibwe IRHCF project; do not start an unrelated project.",
        "Original project task: " + safeText(parent.task, 5000),
        "Requested changes: " + changes,
        "Keep existing behavior and design unless the user explicitly asks to change it.",
        "Return complete updated contents for every existing project file that remains needed. Add or remove files only when the requested changes require it. Label every code block with its exact filename.",
        "Existing verified files: " + fileNames.join(", "),
        "Current project source files follow:",
        projectFiles
      ].join("\n\n");
      const artifactRequest = [
        "Build and revise the existing project files: " + fileNames.join(", "),
        "Original project task: " + safeText(parent.task, 5000),
        "Requested changes: " + changes
      ].join("\n");
      const created = await engine.createTask({
        userId: req.user.id,
        task: revisionPrompt,
        sessionId: parent.session_id || parent.sessionId || null,
        priority: parent.priority,
        metadata: {
          source: "project_revision",
          parentTaskId: taskId,
          revisionOfTaskId: taskId,
          deliverableRequired: true,
          requestedTask: artifactRequest,
          expectedFiles: fileNames,
          revisionRequest: changes
        }
      });
      return res.status(201).json({ success: true, task: created, parentTaskId: taskId });
    } catch (error) {
      return res.status(500).json({
        success: false,
        code: error?.code || "PROJECT_REVISION_CREATE_FAILED",
        error: safeText(error?.message || "Could not create project revision task.", 500)
      });
    }
  });

  const handleTaskTransition = (action, operation) => async (req, res) => {
    const taskId = Number(req.params.id);
    if (!Number.isSafeInteger(taskId) || taskId <= 0) {
      return res.status(400).json({
        success: false,
        code: "TASK_ID_INVALID",
        error: "Invalid task id."
      });
    }
    try {
      const task = await operation(taskId, req.user.id);
      if (!task) {
        return res.status(409).json({
          success: false,
          code: "TASK_TRANSITION_NOT_ALLOWED",
          error: "Task was not found for this account or its current state does not allow this action."
        });
      }
      return res.json({ success: true, task });
    } catch (error) {
      console.error("[TASK ROUTE] Could not " + action + " task:", error?.message || error);
      return res.status(500).json({
        success: false,
        code: "TASK_TRANSITION_FAILED",
        error: "Could not " + action + " this task. Please try again."
      });
    }
  };

  router.post("/:id/pause", authenticateToken, handleTaskTransition("pause", (id, userId) => engine.pauseTask(id, userId)));
  router.post("/:id/resume", authenticateToken, handleTaskTransition("resume", (id, userId) => engine.resumeTask(id, userId)));
  router.post("/:id/cancel", authenticateToken, handleTaskTransition("cancel", (id, userId) => engine.cancelTask(id, userId)));

  return router;
}

module.exports = {
  TaskEngine,
  TASK_STATES,
  createTaskRouter,
  isUsableTaskResult
};
