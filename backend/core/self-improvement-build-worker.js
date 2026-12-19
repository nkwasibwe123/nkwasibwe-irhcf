"use strict";

function asJson(value, maxBytes = 12000) {
  let encoded;
  try { encoded = JSON.stringify(value ?? null); } catch { encoded = "null"; }
  return encoded.length > maxBytes ? encoded.slice(0, maxBytes) + "…" : encoded;
}

function buildCandidateTask(proposal) {
  return [
    "IRHCF GUARDED SELF-IMPROVEMENT: create an isolated, reviewable candidate only.",
    "Analyze the proposal and its evidence. Research relevant open-source approaches when research tools are available.",
    "Produce reusable candidate source files and focused automated tests as task artifacts.",
    "Run tests and security checks only in an approved isolated sandbox. If no sandbox or required tool is available, report BLOCKED; do not claim verification.",
    "Do not modify production files, register/enable capabilities, change credentials, spend additional funds, publish, merge, or deploy.",
    "Do not promote the candidate or change production until explicit human approval is recorded.",
    "Return evidence: files created, exact test commands/results, security findings, dependency/license review, and remaining risks.",
    "",
    "PROPOSAL:",
    "Target: " + String(proposal.target || "").slice(0, 300),
    "Reason: " + String(proposal.reason || "").slice(0, 3000),
    "Requested changes: " + asJson(proposal.changes),
    "Observed evidence: " + asJson(proposal.evidence)
  ].join("\n");
}

class SelfImprovementBuildWorker {
  constructor({
    pool,
    enabled = false,
    allowBillableProviderUsage = false,
    providerConfigured = false,
    pollIntervalMs = 60000,
    logger = console
  } = {}) {
    if (!pool || typeof pool.connect !== "function") {
      throw new Error("SelfImprovementBuildWorker requires a PostgreSQL pool with connect().");
    }
    this.pool = pool;
    this.enabled = enabled === true;
    this.allowBillableProviderUsage = allowBillableProviderUsage === true;
    this.providerConfigured = providerConfigured === true;
    this.pollIntervalMs = Math.max(15000, Number(pollIntervalMs) || 60000);
    this.logger = logger;
    this.running = false;
    this.active = false;
    this.timer = null;
    this.lastRunAt = null;
    this.lastResult = null;
    this.lastError = null;
  }

  get isAuthorized() {
    return this.enabled && this.allowBillableProviderUsage && this.providerConfigured;
  }

  get disabledReason() {
    if (!this.enabled) return "IRHCF_AUTONOMOUS_BUILD_ENABLED is not true";
    if (!this.allowBillableProviderUsage) return "Explicit billable-provider usage approval is not configured";
    if (!this.providerConfigured) return "No supported AI provider is configured";
    return null;
  }

  async tick() {
    if (!this.isAuthorized) {
      return { skipped: true, reason: this.disabledReason, queued: 0 };
    }
    if (this.active) return { skipped: true, reason: "build_queue_already_running" };
    this.active = true;
    let client = null;
    try {
      client = await this.pool.connect();
      await client.query("BEGIN");
      const reconciledResult = await client.query(
        `UPDATE self_improvement_proposals AS proposal
         SET build_status = CASE
               WHEN task.status = 'COMPLETED' AND EXISTS (
                 SELECT 1 FROM task_artifacts AS artifact
                 WHERE artifact.task_id = task.id AND artifact.user_id = task.user_id AND artifact.verified = TRUE
               ) THEN 'CANDIDATE_CREATED_UNVERIFIED'
               ELSE 'BLOCKED'
             END,
             build_error = CASE
               WHEN task.status = 'COMPLETED' AND EXISTS (
                 SELECT 1 FROM task_artifacts AS artifact
                 WHERE artifact.task_id = task.id AND artifact.user_id = task.user_id AND artifact.verified = TRUE
               ) THEN 'Candidate artifacts were persisted; isolated lifecycle verification and human review are still required.'
               WHEN task.status = 'COMPLETED'
                 THEN 'Task completed without persisted candidate artifacts; no candidate is recorded.'
               ELSE COALESCE(task.error, 'Candidate task did not complete successfully.')
             END,
             updated_at = CURRENT_TIMESTAMP
         FROM tasks AS task
         WHERE proposal.build_status = 'QUEUED'
           AND proposal.build_task_id = task.id
           AND task.status IN ('COMPLETED','FAILED','CANCELLED')
         RETURNING proposal.id`
      );
      const reconciled = Number(reconciledResult.rowCount ?? reconciledResult.rows?.length ?? 0);
      const selected = await client.query(
        `SELECT id,user_id,target,reason,changes,evidence
         FROM self_improvement_proposals
         WHERE status IN ('PROPOSED','BLOCKED')
           AND build_status = 'NOT_REQUESTED'
         ORDER BY created_at ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1`
      );
      if (!selected.rows.length) {
        await client.query("COMMIT");
        this.lastRunAt = new Date().toISOString();
        this.lastResult = { queued: 0, reconciled, reason: "no_eligible_proposals" };
        this.lastError = null;
        return this.lastResult;
      }

      const proposal = selected.rows[0];
      const inserted = await client.query(
        `INSERT INTO tasks
          (user_id,task,status,priority,attempts,max_attempts,progress,checkpoint,metadata,next_run_at,created_at,updated_at)
         VALUES ($1,$2,'PLANNED',20,0,2,0,'{}'::jsonb,$3::jsonb,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
         RETURNING id`,
        [
          proposal.user_id,
          buildCandidateTask(proposal),
          JSON.stringify({
            origin: "autonomous_self_improvement",
            proposalId: proposal.id,
            candidateOnly: true,
            productionMutationAllowed: false,
            promotionRequiresHumanApproval: true
          })
        ]
      );
      const taskId = inserted.rows[0]?.id;
      if (!taskId) throw new Error("Candidate task insert did not return an id.");

      await client.query(
        `UPDATE self_improvement_proposals
         SET build_status='QUEUED', build_task_id=$2,
             build_requested_at=CURRENT_TIMESTAMP, build_error=NULL,
             updated_at=CURRENT_TIMESTAMP
         WHERE id=$1`,
        [proposal.id, taskId]
      );
      await client.query("COMMIT");

      this.lastRunAt = new Date().toISOString();
      this.lastResult = { queued: 1, reconciled, proposalId: proposal.id, taskId };
      this.lastError = null;
      return this.lastResult;
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      this.lastRunAt = new Date().toISOString();
      this.lastError = String(error?.message || error).slice(0, 500);
      this.logger.error?.("[SELF_IMPROVEMENT_BUILD] Queueing failed:", this.lastError);
      throw error;
    } finally {
      this.active = false;
      client?.release();
    }
  }

  start() {
    if (this.running) return this;
    this.running = true;
    if (!this.isAuthorized) {
      this.logger.info?.("[SELF_IMPROVEMENT_BUILD] Disabled:", this.disabledReason);
      return this;
    }
    this.timer = setInterval(() => this.tick().catch(() => {}), this.pollIntervalMs);
    if (typeof this.timer.unref === "function") this.timer.unref();
    this.tick().catch(() => {});
    this.logger.info?.("[SELF_IMPROVEMENT_BUILD] Guarded candidate queue started.");
    return this;
  }

  stop() {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  getRuntimeState() {
    return {
      running: this.running,
      enabled: this.enabled,
      authorized: this.isAuthorized,
      disabledReason: this.disabledReason,
      pollIntervalMs: this.pollIntervalMs,
      active: this.active,
      lastRunAt: this.lastRunAt,
      lastResult: this.lastResult,
      lastError: this.lastError
    };
  }
}

module.exports = { SelfImprovementBuildWorker, buildCandidateTask };
