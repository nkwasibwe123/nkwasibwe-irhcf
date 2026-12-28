"use strict";

const crypto = require("node:crypto");
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const RUNNER_ID = /^[A-Za-z0-9-]{16,80}$/;
function id(value, field) {
  if (typeof value !== "string" || !ID.test(value.trim())) throw new TypeError(field + " must be a valid identifier");
  return value.trim();
}
function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}
function createPostgresExecutionEvidenceRepository(pool, options = {}) {
  if (!pool || typeof pool.connect !== "function" || typeof pool.query !== "function") {
    throw new TypeError("A PostgreSQL pool is required");
  }
  const now = typeof options.now === "function" ? options.now : () => new Date();
  let schemaPromise = null;

  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = (async () => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["hand_of_god_execution_evidence_schema_v1"]);
          await client.query(`
            CREATE TABLE IF NOT EXISTS hand_of_god_execution_evidence (
              evidence_id TEXT PRIMARY KEY,
              evidence_ref TEXT NOT NULL UNIQUE,
              task_id TEXT NOT NULL,
              part_id TEXT NOT NULL,
              worker_id TEXT NOT NULL,
              grant_id TEXT NOT NULL,
              runner_id TEXT NOT NULL UNIQUE,
              isolation TEXT NOT NULL CHECK (isolation IN ('hardened_container','microvm')),
              exit_code INTEGER NOT NULL CHECK (exit_code=0),
              output_digest TEXT NOT NULL,
              review_output JSONB,
              duration_ms INTEGER,
              created_at TIMESTAMPTZ NOT NULL
            )
          `);
          await client.query("ALTER TABLE hand_of_god_execution_evidence ADD COLUMN IF NOT EXISTS review_output JSONB");
          await client.query(`
            CREATE TABLE IF NOT EXISTS hand_of_god_execution_evidence_access (
              access_id TEXT PRIMARY KEY,
              evidence_ref TEXT NOT NULL,
              task_id TEXT NOT NULL,
              reviewer_id TEXT NOT NULL,
              accessed_at TIMESTAMPTZ NOT NULL
            )
          `);
          await client.query("CREATE INDEX IF NOT EXISTS idx_hog_evidence_access_task ON hand_of_god_execution_evidence_access(task_id,accessed_at)");
          await client.query(`
            CREATE OR REPLACE FUNCTION hand_of_god_evidence_access_immutable()
            RETURNS trigger AS $$
            BEGIN
              RAISE EXCEPTION 'HAND OF GOD evidence access log is append-only';
            END;
            $$ LANGUAGE plpgsql
          `);
          await client.query("DROP TRIGGER IF EXISTS hand_of_god_evidence_access_no_mutation ON hand_of_god_execution_evidence_access");
          await client.query(`
            CREATE TRIGGER hand_of_god_evidence_access_no_mutation
            BEFORE UPDATE OR DELETE ON hand_of_god_execution_evidence_access
            FOR EACH ROW EXECUTE FUNCTION hand_of_god_evidence_access_immutable()
          `);
          await client.query("CREATE INDEX IF NOT EXISTS idx_hog_execution_evidence_task ON hand_of_god_execution_evidence(task_id,worker_id,created_at)");
          await client.query(`
            CREATE OR REPLACE FUNCTION hand_of_god_execution_evidence_immutable()
            RETURNS trigger AS $$
            BEGIN
              RAISE EXCEPTION 'HAND OF GOD execution evidence is append-only';
            END;
            $$ LANGUAGE plpgsql
          `);
          await client.query("DROP TRIGGER IF EXISTS hand_of_god_execution_evidence_no_mutation ON hand_of_god_execution_evidence");
          await client.query(`
            CREATE TRIGGER hand_of_god_execution_evidence_no_mutation
            BEFORE UPDATE OR DELETE ON hand_of_god_execution_evidence
            FOR EACH ROW EXECUTE FUNCTION hand_of_god_execution_evidence_immutable()
          `);
          await client.query("COMMIT");
        } catch (error) {
          try { await client.query("ROLLBACK"); } catch {}
          throw error;
        } finally { client.release(); }
      })().catch(error => { schemaPromise = null; throw error; });
    }
    return schemaPromise;
  }

  function redactReviewText(value) {
    return String(value || "").slice(0,20000)
      .replace(/(authorization\s*[:=]\s*(?:bearer|basic)\s+)[^\s,;]+/gi, "$1[REDACTED]")
      .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret|credential|database_url|connection_string|dsn)\s*[:=]\s*)[^\s,;]+/gi, "$1[REDACTED]")
      .replace(/(postgres(?:ql)?:\/\/[^:\s/]+:)[^@\s/]+@/gi, "$1[REDACTED]@")
      .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})\b/g, "[REDACTED_TOKEN]")
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]");
  }

  async function recordSandboxResult(input = {}) {
    const taskId = id(input.taskId, "taskId");
    const partId = id(input.partId, "partId");
    const workerId = id(input.workerId, "workerId");
    const grantId = id(input.grantId, "grantId");
    const runnerId = String(input.runnerId || "");
    if (!RUNNER_ID.test(runnerId)) throw new TypeError("runnerId must be a traceable runner identifier");
    if (input.passed !== true || input.exitCode !== 0) throw new Error("Only successful sandbox runs can become evidence");
    if (!["hardened_container","microvm"].includes(input.isolation)) throw new Error("Verified sandbox isolation is required");
    const output = {
      stdout:redactReviewText(input.stdout),
      stderr:redactReviewText(input.stderr),
      exitCode:input.exitCode,
      durationMs:Number.isSafeInteger(input.durationMs) && input.durationMs >= 0 ? input.durationMs : null,
      isolation:input.isolation,
      runnerId
    };
    const outputDigest = crypto.createHash("sha256").update(canonical(output)).digest("hex");
    const evidenceRef = "sandbox-runner:" + runnerId;
    const createdAt = now().toISOString();
    await ensureSchema();
    const result = await pool.query(
      `INSERT INTO hand_of_god_execution_evidence
       (evidence_id,evidence_ref,task_id,part_id,worker_id,grant_id,runner_id,isolation,exit_code,output_digest,review_output,duration_ms,created_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13)
       RETURNING evidence_id,evidence_ref,task_id,part_id,worker_id,grant_id,runner_id,isolation,exit_code,output_digest,duration_ms,created_at`,
      [runnerId,evidenceRef,taskId,partId,workerId,grantId,runnerId,input.isolation,0,outputDigest,JSON.stringify(output),output.durationMs,createdAt]
    );
    if (!result.rows?.[0]) throw new Error("Execution evidence was not persisted");
    return result.rows[0];
  }

  async function getReviewPackage(evidenceRefValue) {
    const evidenceRef = String(evidenceRefValue || "");
    if (!/^sandbox-runner:[A-Za-z0-9-]{16,80}$/.test(evidenceRef)) throw new Error("A recognized sandbox evidence reference is required");
    await ensureSchema();
    const result = await pool.query(
      `SELECT evidence_id,evidence_ref,task_id,part_id,worker_id,grant_id,runner_id,isolation,exit_code,output_digest,review_output,duration_ms,created_at
       FROM hand_of_god_execution_evidence WHERE evidence_ref=$1 LIMIT 1`,
      [evidenceRef]
    );
    const row = result.rows?.[0];
    if (!row || !row.review_output || row.exit_code !== 0 || !["hardened_container","microvm"].includes(row.isolation) || !/^[a-f0-9]{64}$/.test(row.output_digest || "")) {
      throw new Error("Reviewable sandbox output is unavailable for this evidence");
    }
    const output = typeof row.review_output === "string" ? JSON.parse(row.review_output) : row.review_output;
    const digest = crypto.createHash("sha256").update(canonical(output)).digest("hex");
    if (digest !== row.output_digest) throw new Error("Stored review output failed its integrity check");
    return Object.freeze({
      evidenceId:row.evidence_id,evidenceRef:row.evidence_ref,taskId:row.task_id,
      partId:row.part_id,workerId:row.worker_id,grantId:row.grant_id,
      runnerId:row.runner_id,isolation:row.isolation,exitCode:row.exit_code,
      outputDigest:row.output_digest,durationMs:row.duration_ms,createdAt:row.created_at,
      output:Object.freeze({stdout:String(output.stdout || ""),stderr:String(output.stderr || "")})
    });
  }

  async function recordReviewAccess(input = {}) {
    const taskId = id(input.taskId, "taskId");
    const reviewerId = id(input.reviewerId, "reviewerId");
    const evidenceRef = String(input.evidenceRef || "");
    if (!/^sandbox-runner:[A-Za-z0-9-]{16,80}$/.test(evidenceRef)) throw new Error("A recognized sandbox evidence reference is required");
    await ensureSchema();
    const accessId = crypto.randomUUID();
    const accessedAt = now().toISOString();
    const result = await pool.query(
      `INSERT INTO hand_of_god_execution_evidence_access(access_id,evidence_ref,task_id,reviewer_id,accessed_at)
       SELECT $1,evidence_ref,task_id,$4,$5 FROM hand_of_god_execution_evidence
       WHERE evidence_ref=$2 AND task_id=$3 AND review_output IS NOT NULL
       RETURNING access_id,evidence_ref,task_id,reviewer_id,accessed_at`,
      [accessId,evidenceRef,taskId,reviewerId,accessedAt]
    );
    if (!result.rows?.[0]) throw new Error("Evidence access audit could not be persisted");
    return result.rows[0];
  }

  async function verifyTaskEvidence(input = {}) {
    const taskId = id(input.taskId, "taskId");
    const assigneeId = id(input.assigneeId, "assigneeId");
    const partId = id(input.partId, "partId");
    const verifierId = id(input.verifierId, "verifierId");
    const evidenceRef = String(input.evidenceRef || "");
    const grantId = id(input.grantId, "grantId");
    if (verifierId === assigneeId) throw new Error("The assigned worker cannot verify their own execution evidence");
    if (typeof input.isIndependentVerifier !== "function" ||
        await input.isIndependentVerifier({ verifierId, taskId, assigneeId, taskCreatorId:input.taskCreatorId || null }) !== true) {
      throw new Error("Authenticated independent verifier authorization is required");
    }
    if (!/^sandbox-runner:[A-Za-z0-9-]{16,80}$/.test(evidenceRef)) {
      throw new Error("A recognized sandbox evidence reference is required");
    }
    await ensureSchema();
    const result = await pool.query(
      `SELECT evidence_id,evidence_ref,task_id,part_id,worker_id,grant_id,runner_id,isolation,exit_code,output_digest,duration_ms,created_at
       FROM hand_of_god_execution_evidence WHERE evidence_ref=$1 LIMIT 1`,
      [evidenceRef]
    );
    const row = result.rows?.[0];
    if (!row || row.task_id !== taskId || row.part_id !== partId || row.worker_id !== assigneeId ||
        row.exit_code !== 0 || row.grant_id !== grantId || !["hardened_container","microvm"].includes(row.isolation) ||
        !/^[a-f0-9]{64}$/.test(row.output_digest || "")) {
      throw new Error("No matching successful sandbox evidence exists for this assigned task");
    }
    return Object.freeze({
      verified:true,
      verifierId,
      evidenceRef:row.evidence_ref,
      evidenceId:row.evidence_id,
      outputDigest:row.output_digest,
      runnerId:row.runner_id,
      grantId:row.grant_id
    });
  }

  return Object.freeze({ ensureSchema, recordSandboxResult, getReviewPackage, recordReviewAccess, verifyTaskEvidence });
}
module.exports = { createPostgresExecutionEvidenceRepository };
