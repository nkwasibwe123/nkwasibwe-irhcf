"use strict";

const crypto = require("node:crypto");

const TASK_ID = /^[a-f0-9]{64}$/;
const MAX_TASKS_PER_INGEST = 500;
const MAX_JSON_BYTES = 64 * 1024;
const DEFAULT_LEASE_SECONDS = 900;

function validateQueue(queue) {
  if (!queue || queue.schema_version !== 1 || !Array.isArray(queue.tasks)) {
    throw new TypeError("Unsupported research review queue");
  }
  if (queue.tasks.length > MAX_TASKS_PER_INGEST) {
    throw new RangeError("Research review queue exceeds the batch limit");
  }
  const tasks = [];
  const seen = new Set();
  for (const raw of queue.tasks) {
    if (!raw || typeof raw.task_id !== "string" || !TASK_ID.test(raw.task_id) ||
        typeof raw.source_url !== "string" || !/^https:\/\//i.test(raw.source_url) ||
        !Array.isArray(raw.assigned_review_roles) || raw.assigned_review_roles.length < 1 ||
        raw.assigned_review_roles.length > 8) {
      throw new TypeError("Invalid research review queue task");
    }
    if (seen.has(raw.task_id)) continue;
    seen.add(raw.task_id);
    const json = JSON.stringify(raw);
    if (Buffer.byteLength(json, "utf8") > MAX_JSON_BYTES) {
      throw new RangeError("Research review task exceeds 64 KiB");
    }
    tasks.push({ taskId: raw.task_id, sourceUrl: raw.source_url, payload: json });
  }
  return tasks;
}

function createPostgresResearchQueueRepository(pool, options = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new TypeError("A PostgreSQL pool with query() and connect() is required");
  }
  const now = typeof options.now === "function" ? options.now : () => new Date();
  const randomUUID = typeof options.randomUUID === "function" ? options.randomUUID : () => crypto.randomUUID();
  let schemaPromise;

  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = pool.query(`
        CREATE TABLE IF NOT EXISTS irhcf_research_review_jobs (
          task_id TEXT PRIMARY KEY CHECK (task_id ~ '^[a-f0-9]{64}$'),
          source_url TEXT NOT NULL CHECK (source_url LIKE 'https://%'),
          payload JSONB NOT NULL,
          state TEXT NOT NULL DEFAULT 'awaiting_review'
            CHECK (state IN ('awaiting_review','claimed','completed','failed')),
          attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
          available_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          lease_owner TEXT,
          lease_token TEXT,
          lease_expires_at TIMESTAMPTZ,
          result JSONB,
          last_error TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          completed_at TIMESTAMPTZ,
          CHECK (
            (state = 'claimed' AND lease_owner IS NOT NULL AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
            OR (state <> 'claimed' AND lease_owner IS NULL AND lease_token IS NULL AND lease_expires_at IS NULL)
          )
        )
      `).then(() => pool.query(`
        CREATE INDEX IF NOT EXISTS idx_irhcf_research_review_claim
        ON irhcf_research_review_jobs (available_at, created_at)
        WHERE state IN ('awaiting_review','claimed')
      `)).then(() => pool.query(`
        CREATE TABLE IF NOT EXISTS irhcf_research_review_retry_events (
          id BIGSERIAL PRIMARY KEY,
          task_id TEXT NOT NULL REFERENCES irhcf_research_review_jobs(task_id) ON DELETE CASCADE,
          actor TEXT NOT NULL,
          previous_attempts INTEGER NOT NULL,
          previous_error TEXT,
          reason TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `)).catch((error) => { schemaPromise = null; throw error; });
    }
    return schemaPromise;
  }

  async function ingest(queue) {
    const tasks = validateQueue(queue);
    await ensureSchema();
    const client = await pool.connect();
    let inserted = 0;
    try {
      await client.query("BEGIN");
      for (const task of tasks) {
        const result = await client.query(
          `INSERT INTO irhcf_research_review_jobs(task_id,source_url,payload)
           VALUES($1,$2,$3::jsonb) ON CONFLICT(task_id) DO NOTHING RETURNING task_id`,
          [task.taskId, task.sourceUrl, task.payload]
        );
        inserted += result.rowCount || 0;
      }
      await client.query("COMMIT");
      return Object.freeze({ received: tasks.length, inserted, duplicates: tasks.length - inserted });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally { client.release(); }
  }

  async function claimNext(workerIdValue, leaseSeconds = DEFAULT_LEASE_SECONDS) {
    const workerId = String(workerIdValue || "").trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(workerId)) {
      throw new TypeError("workerId must be a valid identifier");
    }
    if (!Number.isInteger(leaseSeconds) || leaseSeconds < 30 || leaseSeconds > 900) {
      throw new RangeError("leaseSeconds must be between 30 and 900");
    }
    await ensureSchema();
    const token = randomUUID();
    const result = await pool.query(`
      WITH candidate AS (
        SELECT task_id FROM irhcf_research_review_jobs
        WHERE (state = 'awaiting_review' AND available_at <= $1)
           OR (state = 'claimed' AND lease_expires_at <= $1)
        ORDER BY available_at ASC, created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      UPDATE irhcf_research_review_jobs AS job
      SET state='claimed', attempts=attempts+1, lease_owner=$2,
          lease_token=$3, lease_expires_at=$1 + ($4 * INTERVAL '1 second'),
          updated_at=$1
      FROM candidate WHERE job.task_id=candidate.task_id
      RETURNING job.task_id, job.source_url, job.payload, job.attempts,
                job.lease_owner, job.lease_token, job.lease_expires_at
    `, [now().toISOString(), workerId, token, leaseSeconds]);
    return result.rows?.[0] || null;
  }

  async function complete(taskId, leaseToken, resultValue) {
    if (typeof taskId !== "string" || !TASK_ID.test(taskId)) throw new TypeError("Invalid taskId");
    if (typeof leaseToken !== "string" || leaseToken.length < 16 || leaseToken.length > 200) throw new TypeError("Invalid lease token");
    const resultJson = JSON.stringify(resultValue);
    if (resultJson === undefined || Buffer.byteLength(resultJson, "utf8") > MAX_JSON_BYTES) {
      throw new RangeError("Review result must be JSON and at most 64 KiB");
    }
    await ensureSchema();
    const result = await pool.query(`
      UPDATE irhcf_research_review_jobs
      SET state='completed', result=$3::jsonb, completed_at=$4,
          updated_at=$4, lease_owner=NULL, lease_token=NULL, lease_expires_at=NULL
      WHERE task_id=$1 AND state='claimed' AND lease_token=$2
        AND lease_expires_at > $4
      RETURNING task_id,state,completed_at
    `, [taskId, leaseToken, resultJson, now().toISOString()]);
    if (!result.rows?.[0]) {
      const error = new Error("Research job lease is missing, expired, or no longer owned");
      error.code = "RESEARCH_JOB_LEASE_LOST";
      throw error;
    }
    return result.rows[0];
  }

  async function fail(taskId, leaseToken, errorValue, options = {}) {
    if (typeof taskId !== "string" || !TASK_ID.test(taskId)) throw new TypeError("Invalid taskId");
    if (typeof leaseToken !== "string" || leaseToken.length < 16 || leaseToken.length > 200) throw new TypeError("Invalid lease token");
    const retryDelaySeconds = options.retryDelaySeconds === undefined ? 60 : options.retryDelaySeconds;
    if (!Number.isInteger(retryDelaySeconds) || retryDelaySeconds < 0 || retryDelaySeconds > 86400) {
      throw new RangeError("retryDelaySeconds must be between 0 and 86400");
    }
    await ensureSchema();
    const message = String(errorValue?.message || errorValue || "Review failed").slice(0, 1000);
    const result = await pool.query(`
      UPDATE irhcf_research_review_jobs
      SET state=CASE WHEN $6 THEN 'awaiting_review' ELSE 'failed' END,
          last_error=$3, available_at=$4 + ($5 * INTERVAL '1 second'),
          updated_at=$4, lease_owner=NULL, lease_token=NULL, lease_expires_at=NULL
      WHERE task_id=$1 AND state='claimed' AND lease_token=$2
        AND lease_expires_at > $4
      RETURNING task_id,state,attempts,available_at
    `, [taskId, leaseToken, message, now().toISOString(), retryDelaySeconds, options.retry === true]);
    if (!result.rows?.[0]) {
      const error = new Error("Research job lease is missing, expired, or no longer owned");
      error.code = "RESEARCH_JOB_LEASE_LOST";
      throw error;
    }
    return result.rows[0];
  }

  async function requeueTransientFailures(limit = 100) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError("Requeue limit must be between 1 and 100");
    }
    await ensureSchema();
    const timestamp = now().toISOString();
    const result = await pool.query(`
      WITH failed AS MATERIALIZED (
        SELECT job.task_id, job.attempts, job.last_error
        FROM irhcf_research_review_jobs AS job
        WHERE job.state='failed'
          AND (
            job.last_error ILIKE '%fetch failed%' OR
            job.last_error ILIKE '%ENOTFOUND%' OR
            job.last_error ILIKE '%ZERO_COST_PROVIDER_UNAVAILABLE%' OR
            job.last_error ILIKE '%AI_PROVIDERS_UNAVAILABLE%' OR
            job.last_error ILIKE '%AI_PROVIDER_UNAVAILABLE%' OR
            job.last_error ILIKE '%ADAPTER_UNAVAILABLE%' OR
            job.last_error ILIKE '%ECONNREFUSED%' OR
            job.last_error ILIKE '%ETIMEDOUT%' OR
            job.last_error ILIKE '%EAI_AGAIN%' OR
            job.last_error ILIKE '%ALL_ADAPTERS_FAILED%' OR
            job.last_error ILIKE '%HTTP 429%' OR
            job.last_error ILIKE '%RESOURCE_EXHAUSTED%' OR
            job.last_error ILIKE '%GROQ_PROVIDER_ERROR%' OR
            job.last_error ILIKE '%GEMINI_PROVIDER_ERROR%' OR
            job.last_error ILIKE '%GEMINI_PROVIDER_TIMEOUT%'
          )
          AND (
            SELECT COUNT(*) FROM irhcf_research_review_retry_events AS event
            WHERE event.task_id=job.task_id AND event.actor='system-provider-recovery'
          ) < 3
        ORDER BY job.updated_at ASC
        LIMIT $1
        FOR UPDATE OF job SKIP LOCKED
      ),
      audit AS (
        INSERT INTO irhcf_research_review_retry_events
          (task_id,actor,previous_attempts,previous_error,reason)
        SELECT task_id,'system-provider-recovery',attempts,last_error,
               'verified_zero_cost_provider_available'
        FROM failed
        RETURNING task_id
      )
      UPDATE irhcf_research_review_jobs AS job
      SET state='awaiting_review', attempts=0, available_at=$2::timestamptz,
          last_error=left('Requeued after zero-cost provider recovery; prior error: ' || coalesce(failed.last_error,''),1000),
          updated_at=$2::timestamptz
      FROM failed
      WHERE job.task_id=failed.task_id
      RETURNING job.task_id
    `, [limit, timestamp]);
    return Object.freeze({
      requeued: result.rowCount || 0,
      taskIds: Object.freeze((result.rows || []).map(row => row.task_id))
    });
  }
  async function getCounts() {
    await ensureSchema();
    const result = await pool.query(`
      SELECT state, COUNT(*)::int AS count
      FROM irhcf_research_review_jobs GROUP BY state
    `);
    return Object.freeze(Object.fromEntries((result.rows || []).map(row => [row.state, row.count])));
  }

  return Object.freeze({ ensureSchema, ingest, claimNext, complete, fail, requeueTransientFailures, getCounts });
}

module.exports = { createPostgresResearchQueueRepository, validateQueue };
