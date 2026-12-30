"use strict";

const crypto = require("node:crypto");

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const KEY_ID = /^[a-zA-Z0-9_-]{1,40}$/;

function rotationError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function ensureNativeStorageKeyRotationSchema(pool) {
  if (!pool || typeof pool.query !== "function") throw new Error("Native storage key rotation requires PostgreSQL.");
  await pool.query(`
    CREATE TABLE IF NOT EXISTS native_storage_key_rotation_jobs (
      job_id UUID PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source_key_id VARCHAR(40) NOT NULL,
      target_key_id VARCHAR(40) NOT NULL,
      state VARCHAR(12) NOT NULL DEFAULT 'queued'
        CHECK (state IN ('queued','running','failed','completed')),
      cursor_created_at TIMESTAMPTZ,
      cursor_object_id UUID,
      scanned BIGINT NOT NULL DEFAULT 0 CHECK (scanned >= 0),
      rotated BIGINT NOT NULL DEFAULT 0 CHECK (rotated >= 0),
      failed BIGINT NOT NULL DEFAULT 0 CHECK (failed >= 0),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      max_attempts INTEGER NOT NULL DEFAULT 20 CHECK (max_attempts BETWEEN 1 AND 50),
      lease_owner VARCHAR(100),
      lease_until TIMESTAMPTZ,
      last_error_code VARCHAR(80),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      completed_at TIMESTAMPTZ,
      UNIQUE(user_id, source_key_id, target_key_id),
      CHECK (source_key_id <> target_key_id),
      CHECK ((cursor_created_at IS NULL) = (cursor_object_id IS NULL))
    );
    ALTER TABLE native_storage_key_rotation_jobs
      ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 20 CHECK (max_attempts BETWEEN 1 AND 50);
    CREATE INDEX IF NOT EXISTS idx_native_storage_key_rotation_claim
      ON native_storage_key_rotation_jobs(state, updated_at)
      WHERE state IN ('queued','running');
  `);
}

function createNativeStorageKeyRotationRepository(pool) {
  if (!pool || typeof pool.query !== "function") throw new Error("Key rotation repository requires PostgreSQL.");

  async function enqueue({ userId, sourceKeyId, targetKeyId } = {}) {
    const owner = Number(userId);
    const source = String(sourceKeyId || "");
    const target = String(targetKeyId || "");
    if (!Number.isSafeInteger(owner) || owner <= 0 || !KEY_ID.test(source) ||
        !KEY_ID.test(target) || source === target) {
      throw rotationError("Invalid native storage key rotation job.", "N_STORAGE_ROTATION_JOB_INVALID");
    }
    const result = await pool.query(`
      INSERT INTO native_storage_key_rotation_jobs
        (job_id,user_id,source_key_id,target_key_id,state)
      VALUES ($1,$2,$3,$4,'queued')
      ON CONFLICT (user_id,source_key_id,target_key_id)
      DO UPDATE SET state=CASE
          WHEN native_storage_key_rotation_jobs.state='failed' THEN 'queued'
          ELSE native_storage_key_rotation_jobs.state END,
        lease_owner=CASE WHEN native_storage_key_rotation_jobs.state='failed' THEN NULL
          ELSE native_storage_key_rotation_jobs.lease_owner END,
        lease_until=CASE WHEN native_storage_key_rotation_jobs.state='failed' THEN NULL
          ELSE native_storage_key_rotation_jobs.lease_until END,
        attempts=CASE WHEN native_storage_key_rotation_jobs.state='failed' THEN 0
          ELSE native_storage_key_rotation_jobs.attempts END,
        completed_at=CASE WHEN native_storage_key_rotation_jobs.state='failed' THEN NULL
          ELSE native_storage_key_rotation_jobs.completed_at END,
        last_error_code=CASE WHEN native_storage_key_rotation_jobs.state='failed' THEN NULL
          ELSE native_storage_key_rotation_jobs.last_error_code END,
        updated_at=NOW()
      RETURNING *
    `, [crypto.randomUUID(), owner, source, target]);
    return result.rows[0] || null;
  }

  async function claim({ workerId, leaseMs = 300000 } = {}) {
    const worker = String(workerId || "");
    if (!/^[a-zA-Z0-9_.:-]{1,100}$/.test(worker) ||
        !Number.isSafeInteger(Number(leaseMs)) || Number(leaseMs) < 5000 || Number(leaseMs) > 1800000) {
      throw rotationError("Invalid key rotation worker lease.", "N_STORAGE_ROTATION_LEASE_INVALID");
    }
    const result = await pool.query(`
      WITH exhausted AS (
        UPDATE native_storage_key_rotation_jobs
        SET state='failed',lease_owner=NULL,lease_until=NULL,
          last_error_code='N_STORAGE_ROTATION_ATTEMPTS_EXHAUSTED',updated_at=NOW()
        WHERE state='running' AND attempts >= max_attempts
          AND (lease_until IS NULL OR lease_until < NOW())
        RETURNING job_id
      ), candidate AS (
        SELECT job_id FROM native_storage_key_rotation_jobs
        WHERE attempts < max_attempts
          AND (state='queued' OR (state='running' AND (lease_until IS NULL OR lease_until < NOW())))
        ORDER BY updated_at ASC,created_at ASC
        FOR UPDATE SKIP LOCKED LIMIT 1
      )
      UPDATE native_storage_key_rotation_jobs AS job
      SET state='running',lease_owner=$1,
        lease_until=NOW()+($2::bigint * INTERVAL '1 millisecond'),
        attempts=attempts+1,updated_at=NOW()
      FROM candidate WHERE job.job_id=candidate.job_id
      RETURNING job.*
    `, [worker, Number(leaseMs)]);
    return result.rows[0] || null;
  }

  async function renew(jobId, workerId, leaseMs = 300000) {
    const result = await pool.query(`
      UPDATE native_storage_key_rotation_jobs
      SET lease_until=NOW()+($3::bigint * INTERVAL '1 millisecond'),updated_at=NOW()
      WHERE job_id=$1 AND state='running' AND lease_owner=$2 AND lease_until>NOW()
      RETURNING job_id
    `, [jobId, workerId, Number(leaseMs)]);
    return result.rowCount === 1;
  }

  async function saveProgress(job, workerId, batch) {
    const cursor = batch.nextCursor || null;
    const result = await pool.query(`
      UPDATE native_storage_key_rotation_jobs
      SET cursor_created_at=$3,cursor_object_id=$4,
        scanned=scanned+$5,rotated=rotated+$6,failed=failed+$7,
        state=CASE WHEN $8::boolean THEN 'completed' ELSE 'queued' END,
        completed_at=CASE WHEN $8::boolean THEN NOW() ELSE NULL END,
        lease_owner=NULL,lease_until=NULL,last_error_code=NULL,updated_at=NOW()
      WHERE job_id=$1 AND state='running' AND lease_owner=$2 AND lease_until>NOW()
      RETURNING *
    `, [job.job_id, workerId,
      cursor?.afterCreatedAt || null, cursor?.afterId || null,
      Number(batch.scanned || 0), Number(batch.rotated || 0), Number(batch.failed || 0),
      !batch.hasMore]);
    return result.rows[0] || null;
  }

  async function fail(job, workerId, errorCode, batch = null) {
    const result = await pool.query(`
      UPDATE native_storage_key_rotation_jobs
      SET state='failed',lease_owner=NULL,lease_until=NULL,
        scanned=scanned+$4,rotated=rotated+$5,failed=failed+$6,
        last_error_code=$3,updated_at=NOW()
      WHERE job_id=$1 AND state='running' AND lease_owner=$2 AND lease_until>NOW()
      RETURNING *
    `, [job.job_id, workerId, String(errorCode || "N_STORAGE_ROTATION_FAILED").slice(0,80),
      Number(batch?.scanned || 0), Number(batch?.rotated || 0), Number(batch?.failed || 0)]);
    return result.rows[0] || null;
  }

  async function list(userId, { limit = 20 } = {}) {
    const owner = Number(userId);
    const pageSize = Math.max(1, Math.min(100, Number(limit) || 20));
    if (!Number.isSafeInteger(owner) || owner <= 0) {
      throw rotationError("Invalid account ID.", "N_STORAGE_USER_INVALID");
    }
    const result = await pool.query(`
      SELECT job_id,user_id,source_key_id,target_key_id,state,
        cursor_created_at,cursor_object_id,scanned,rotated,failed,attempts,max_attempts,
        last_error_code,created_at,updated_at,completed_at
      FROM native_storage_key_rotation_jobs
      WHERE user_id=$1 ORDER BY created_at DESC,job_id DESC LIMIT $2
    `, [owner, pageSize]);
    return result.rows || [];
  }

  async function get(jobId) {
    if (!UUID.test(String(jobId || ""))) throw rotationError("Invalid rotation job ID.", "N_STORAGE_ROTATION_JOB_INVALID");
    const result = await pool.query("SELECT * FROM native_storage_key_rotation_jobs WHERE job_id=$1", [jobId]);
    return result.rows[0] || null;
  }

  return Object.freeze({ enqueue, claim, renew, saveProgress, fail, get, list });
}

function createNativeStorageKeyRotationWorker({
  jobs,
  service,
  workerId = "n-storage-key-rotation-" + crypto.randomUUID(),
  intervalMs = 0,
  batchSize = 25,
  leaseMs = 300000,
  logger = console,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval
} = {}) {
  if (!jobs || !["claim","renew","saveProgress","fail"].every(name => typeof jobs[name] === "function") ||
      !service || typeof service.rotateEncryptionKeys !== "function") {
    throw new Error("Key rotation worker requires durable jobs and native storage service.");
  }
  const interval = Number(intervalMs);
  const size = Number(batchSize);
  if (!Number.isSafeInteger(interval) || interval < 0 || (interval > 0 && interval < 60000) ||
      !Number.isSafeInteger(size) || size < 1 || size > 25 ||
      !Number.isSafeInteger(Number(leaseMs)) || Number(leaseMs) < 10000 || Number(leaseMs) > 1800000) {
    throw rotationError("Invalid key rotation worker configuration.", "N_STORAGE_ROTATION_CONFIG_INVALID");
  }
  let running = false;
  let timer = null;
  let inFlight = null;
  let lastRunAt = null;
  let lastJobId = null;
  let lastResult = null;
  let lastError = null;

  async function runOnce() {
    if (interval === 0) throw rotationError("Automatic key rotation is disabled.", "N_STORAGE_ROTATION_WORKER_DISABLED");
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const job = await jobs.claim({ workerId, leaseMs });
      if (!job) return { claimed: false };
      lastJobId = job.job_id;
      let heartbeatError = null;
      let active = true;
      let heartbeat = Promise.resolve();
      const heartbeatTimer = setIntervalFn(() => {
        if (!active || heartbeatError) return;
        heartbeat = heartbeat.then(async () => {
          if (!active || heartbeatError) return;
          if (!await jobs.renew(job.job_id, workerId, leaseMs)) {
            throw rotationError("Key rotation job lease was lost.", "N_STORAGE_ROTATION_LEASE_LOST");
          }
        }).catch(error => { heartbeatError = error; });
      }, Math.max(5000, Math.floor(leaseMs / 3)));
      if (typeof heartbeatTimer?.unref === "function") heartbeatTimer.unref();
      try {
        const batch = await service.rotateEncryptionKeys(
          job.user_id, job.source_key_id, job.target_key_id,
          { limit: size, afterCreatedAt: job.cursor_created_at, afterId: job.cursor_object_id }
        );
        active = false;
        clearIntervalFn(heartbeatTimer);
        await heartbeat;
        if (heartbeatError) throw heartbeatError;
        if (batch.failed > 0) {
          await jobs.fail(job, workerId, "N_STORAGE_ROTATION_BATCH_PARTIAL_FAILURE", batch);
          throw rotationError("Key rotation batch has failed objects; the durable job was paused for operator review.", "N_STORAGE_ROTATION_BATCH_PARTIAL_FAILURE");
        }
        const saved = await jobs.saveProgress(job, workerId, batch);
        if (!saved) throw rotationError("Key rotation progress lease was lost.", "N_STORAGE_ROTATION_LEASE_LOST");
        const result = {
          claimed: true,
          jobId: job.job_id,
          scanned: batch.scanned,
          rotated: batch.rotated,
          completed: saved.state === "completed",
          hasMore: batch.hasMore
        };
        lastRunAt = new Date().toISOString();
        lastResult = result;
        lastError = null;
        return result;
      } catch (error) {
        active = false;
        clearIntervalFn(heartbeatTimer);
        await heartbeat;
        if (!heartbeatError && error?.code !== "N_STORAGE_ROTATION_BATCH_PARTIAL_FAILURE") {
          await jobs.fail(job, workerId, error?.code || "N_STORAGE_ROTATION_FAILED").catch(() => {});
        }
        lastRunAt = new Date().toISOString();
        lastError = String(error?.code || error?.message || error).slice(0, 120);
        throw error;
      }
    })().finally(() => { inFlight = null; });
    return inFlight;
  }

  return Object.freeze({
    async start() {
      if (interval === 0 || running) return;
      running = true;
      timer = setIntervalFn(() => {
        void runOnce().catch(error => logger.error?.("[N_STORAGE_KEY_ROTATION] Run failed:", error));
      }, interval);
      if (typeof timer?.unref === "function") timer.unref();
    },
    async stop() {
      running = false;
      if (timer) clearIntervalFn(timer);
      timer = null;
      if (inFlight) await inFlight.catch(() => {});
    },
    runOnce,
    getRuntimeState() {
      return { enabled: interval > 0, running, intervalMs: interval, batchSize: size,
        lastRunAt, lastJobId, lastResult, lastError, inFlight: Boolean(inFlight) };
    }
  });
}

module.exports = {
  ensureNativeStorageKeyRotationSchema,
  createNativeStorageKeyRotationRepository,
  createNativeStorageKeyRotationWorker
};
