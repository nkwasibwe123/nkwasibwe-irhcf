"use strict";

const { authorizeProposalBuild } = require("./autonomy-control-enforcement");

function asJson(value, maxBytes = 12000) {
  let encoded;
  try { encoded = JSON.stringify(value ?? null); } catch { encoded = "null"; }
  return encoded.length > maxBytes ? encoded.slice(0, maxBytes) + "…" : encoded;
}

function capabilityName(target) {
  const slug = String(target || "capability").toLowerCase()
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48) || "capability";
  return "improvement_" + slug;
}

function proposalLifecycleSourceId(proposal) {
  return String(proposal?.id || "") + ":" + String(proposal?.build_approval?.controlId || "");
}

function buildLifecycleGoal(proposal) {
  return [
    "Build a reusable, isolated software capability to address this evidence-backed IRHCF improvement.",
    "Reason: " + String(proposal.reason || "").slice(0, 2500),
    "Requested changes: " + asJson(proposal.changes),
    "Observed evidence: " + asJson(proposal.evidence),
    "Create complete source and Node.js tests. Research trustworthy open-source references and review licenses.",
    "Run functional tests, security review and regression checks only through the configured isolated sandbox.",
    "Repair failed checks within the bounded lifecycle limit. If any required adapter or sandbox is unavailable, stop as BLOCKED.",
    "Never edit production code, register/enable the capability, change credentials, publish, merge or deploy."
  ].join("\n");
}

function candidateOutcome(record) {
  const blocker = Array.isArray(record?.blockers) ? record.blockers.at(-1) : null;
  const failure = String(blocker?.reason || record?.error || "Lifecycle failed before a release candidate was verified.").slice(0, 1000);

  // A failed lifecycle is never promotable, even if an earlier stage left
  // an unpublished artifact behind. Only non-failed terminal records may
  // surface a candidate for human review.
  if (record?.status === "failed") {
    return { status: "FAILED", error: failure };
  }

  const artifacts = Array.isArray(record?.artifacts) ? record.artifacts : [];
  const hasCandidate = artifacts.some(item => item?.kind === "unpublished_candidate");
  if (hasCandidate) {
    return {
      status: "CANDIDATE_READY_FOR_REVIEW",
      error: "Lifecycle produced an unpublished candidate. Human review and explicit promotion remain required."
    };
  }

  return {
    status: "BLOCKED",
    error: failure
  };
}

class SelfImprovementBuildWorker {
  constructor({
    pool,
    lifecycleRuntime,
    enabled = false,
    allowBillableProviderUsage = false,
    allowBillableSandboxUsage = false,
    providerConfigured = false,
    localProviderConfigured = false,
    sandboxConfigured = false,
    sandboxHealthCheck,
    pollIntervalMs = 60000,
    maxProposalsPerDay = 1,
    emergencyStop = () => String(process.env.IRHCF_AUTONOMY_EMERGENCY_STOP || "").trim().toLowerCase() === "true",
    logger = console
  } = {}) {
    if (!pool || typeof pool.connect !== "function" || typeof pool.query !== "function") {
      throw new Error("SelfImprovementBuildWorker requires a PostgreSQL pool.");
    }
    this.pool = pool;
    this.lifecycleRuntime = lifecycleRuntime;
    this.enabled = enabled === true;
    this.allowBillableProviderUsage = allowBillableProviderUsage === true;
    this.allowBillableSandboxUsage = allowBillableSandboxUsage === true;
    this.providerConfigured = providerConfigured === true;
    this.localProviderConfigured = localProviderConfigured === true;
    this.sandboxConfigured = sandboxConfigured === true;
    this.sandboxHealthCheck = sandboxHealthCheck;
    this.pollIntervalMs = Math.max(15000, Number(pollIntervalMs) || 60000);
    this.maxProposalsPerDay = Number.isFinite(Number(maxProposalsPerDay))
      ? Math.max(0, Math.min(100, Math.trunc(Number(maxProposalsPerDay))))
      : 1;
    this.logger = logger;
    this.emergencyStop = typeof emergencyStop === "function" ? emergencyStop : () => emergencyStop === true;
    this.running = false;
    this.active = false;
    this.timer = null;
    this.lastRunAt = null;
    this.lastResult = null;
    this.lastError = null;
  }

  get isAuthorized() {
    return this.enabled && this.maxProposalsPerDay > 0 && this.providerConfigured &&
      (this.localProviderConfigured || this.allowBillableProviderUsage) &&
      this.sandboxConfigured && this.allowBillableSandboxUsage &&
      typeof this.lifecycleRuntime?.start === "function" &&
      typeof this.sandboxHealthCheck === "function";
  }

  get disabledReason() {
    if (!this.enabled) return "IRHCF_AUTONOMOUS_BUILD_ENABLED is not true";
    if (this.maxProposalsPerDay === 0) return "Autonomous build daily proposal budget is set to zero";
    if (!this.providerConfigured) return "No local or OpenAI model provider is configured";
    if (!this.localProviderConfigured && !this.allowBillableProviderUsage) return "Explicit billable-provider usage approval is not configured";
    if (!this.sandboxConfigured) return "Isolated sandbox runner is not configured";
    if (!this.allowBillableSandboxUsage) return "Explicit billable sandbox usage approval is not configured";
    if (typeof this.lifecycleRuntime?.start !== "function") return "Capability lifecycle runtime is unavailable";
    if (typeof this.sandboxHealthCheck !== "function") return "Sandbox readiness probe is unavailable";
    return null;
  }

  async persistOutcome(proposalId, record) {
    const outcome = candidateOutcome(record);
    await this.pool.query(
      `UPDATE self_improvement_proposals
       SET build_status=$2, build_error=$3, updated_at=CURRENT_TIMESTAMP
       WHERE id=$1 AND build_status='RUNNING'`,
      [proposalId, outcome.status, outcome.error]
    );
    return outcome;
  }

  watchCompletion(proposalId, completion, leaseClient, lockKey) {
    Promise.resolve(completion)
      .then(record => this.persistOutcome(proposalId, record))
      .catch(error => {
        this.pool.query(
          `UPDATE self_improvement_proposals
           SET build_status='FAILED', build_error=$2, updated_at=CURRENT_TIMESTAMP
           WHERE id=$1 AND build_status='RUNNING'`,
          [proposalId, String(error?.message || error).slice(0, 1000)]
        ).catch(() => {});
      })
      .finally(async () => {
        if (!leaseClient) return;
        await leaseClient.query("SELECT pg_advisory_unlock(1414677318, hashtext($1))", [lockKey]).catch(() => {});
        leaseClient.release();
      });
  }
  async reconcileActive() {
    const active = await this.pool.query(
      `SELECT id,user_id,target,build_lifecycle_id,build_approval
       FROM self_improvement_proposals
       WHERE build_status='RUNNING' AND build_lifecycle_id IS NOT NULL
       ORDER BY build_requested_at ASC
       LIMIT 25`
    );
    let reconciled = 0;
    for (const proposal of active.rows || []) {
      const record = await this.lifecycleRuntime.store.get(proposal.build_lifecycle_id);
      if (!record) {
        await this.pool.query(
          `UPDATE self_improvement_proposals
           SET build_status='FAILED',
               build_error='Durable capability lifecycle record is missing; human review is required before retry.',
               updated_at=CURRENT_TIMESTAMP
           WHERE id=$1 AND build_status='RUNNING' AND build_lifecycle_id=$2`,
          [proposal.id, proposal.build_lifecycle_id]
        );
        reconciled += 1;
        continue;
      }
      if (record.status === "running") {
        const authorization = authorizeProposalBuild({
          actorId: proposal.user_id,
          capability: capabilityName(proposal.target),
          approval: proposal.build_approval,
          adapterAvailable: typeof this.lifecycleRuntime?.resume === "function" || typeof this.lifecycleRuntime?.start === "function",
          emergencyStop: this.isEmergencyStopActive(),
          zeroCostMode: true
        });
        if (!authorization.allowed) {
          await this.pool.query(
            `UPDATE self_improvement_proposals
             SET build_error=$3, updated_at=CURRENT_TIMESTAMP
             WHERE id=$1 AND build_status='RUNNING' AND build_lifecycle_id=$2`,
            [proposal.id, proposal.build_lifecycle_id, String(authorization.reason || authorization.code).slice(0, 1000)]
          );
          continue;
        }
        const leaseClient = await this.pool.connect();
        const lockKey = "irhcf-capability-lifecycle:" + String(record.id);
        let locked = false;
        try {
          const lockResult = await leaseClient.query(
            "SELECT pg_try_advisory_lock(1414677318, hashtext($1)) AS locked",
            [lockKey]
          );
          locked = lockResult.rows?.[0]?.locked === true;
          if (!locked) { leaseClient.release(); continue; }
          const started = typeof this.lifecycleRuntime.resume === "function"
            ? this.lifecycleRuntime.resume(record)
            : await this.lifecycleRuntime.start({
                capability: record.capability, goal: record.goal, reason: record.reason,
                constraints: Array.isArray(record.constraints) ? record.constraints : [],
                ownerUserId: record.ownerUserId,
                sourceProposalId: record.sourceProposalId || String(proposal.id)
              });
          this.watchCompletion(proposal.id, started.completion, leaseClient, lockKey);
          reconciled += 1;
        } catch (error) {
          if (locked) await leaseClient.query("SELECT pg_advisory_unlock(1414677318, hashtext($1))", [lockKey]).catch(() => {});
          leaseClient.release();
          this.logger.error?.("[SELF_IMPROVEMENT_BUILD] Lifecycle resume failed:", String(error?.message || error).slice(0, 500));
        }
        continue;
      }
      await this.persistOutcome(proposal.id, record);
      reconciled += 1;
    }
    return reconciled;
  }
  isEmergencyStopActive() {
    try { return this.emergencyStop() === true; }
    catch { return true; }
  }

  async tick() {
    if (!this.isAuthorized) {
      return { skipped: true, reason: this.disabledReason, started: 0 };
    }
    if (this.isEmergencyStopActive()) {
      return { skipped: true, reason: "autonomy_emergency_stop_active", started: 0 };
    }
    if (this.active) return { skipped: true, reason: "build_queue_already_running" };
    this.active = true;
    let client = null;
    let proposal = null;
    let startedLifecycle = null;
    let lifecycleLockKey = null;
    try {
      const sandboxHealth = await this.sandboxHealthCheck();
      if (sandboxHealth?.ready !== true) {
        this.lastRunAt = new Date().toISOString();
        this.lastResult = { skipped: true, started: 0, reason: "sandbox_not_ready" };
        this.lastError = String(sandboxHealth?.reason || "Sandbox runner health check failed.").slice(0, 500);
        return { ...this.lastResult, details: this.lastError };
      }
      const reconciled = await this.reconcileActive();
      client = await this.pool.connect();
      await client.query("BEGIN");

      // Serialize the rolling-window budget check across every worker instance
      // sharing this PostgreSQL database. A process-local flag is insufficient
      // when Render scales or restarts multiple worker processes.
      await client.query("SELECT pg_advisory_xact_lock($1, $2)", [1414677318, 1]);
      const budget = await client.query(
        `SELECT COUNT(*)::int AS count
         FROM self_improvement_proposals
         WHERE build_requested_at >= CURRENT_TIMESTAMP - INTERVAL '24 hours'
           AND build_status IN ('RUNNING','CANDIDATE_READY_FOR_REVIEW','BLOCKED','FAILED')`
      );
      const proposalsStarted = Number(budget.rows?.[0]?.count || 0);
      if (proposalsStarted >= this.maxProposalsPerDay) {
        await client.query("COMMIT");
        this.lastRunAt = new Date().toISOString();
        this.lastResult = {
          started: 0,
          reconciled,
          reason: "daily_build_budget_exhausted",
          proposalsStarted,
          maxProposalsPerDay: this.maxProposalsPerDay
        };
        this.lastError = null;
        return this.lastResult;
      }
      const selected = await client.query(
        `SELECT id,user_id,target,reason,changes,evidence,build_approval
         FROM self_improvement_proposals
         WHERE status IN ('PROPOSED','BLOCKED')
           AND build_status = 'NOT_REQUESTED'
           AND build_approval->>'status' = 'approved'
         ORDER BY created_at ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1`
      );
      if (!selected.rows.length) {
        await client.query("COMMIT");
        this.lastRunAt = new Date().toISOString();
        this.lastResult = { started: 0, reconciled, reason: "no_eligible_proposals" };
        this.lastError = null;
        return this.lastResult;
      }

      proposal = selected.rows[0];
      const authorization = authorizeProposalBuild({
        actorId: proposal.user_id,
        capability: capabilityName(proposal.target),
        approval: proposal.build_approval,
        adapterAvailable: typeof this.lifecycleRuntime?.start === "function",
        emergencyStop: this.isEmergencyStopActive(),
        zeroCostMode: true
      });
      if (!authorization.allowed) {
        await client.query(
          `UPDATE self_improvement_proposals
           SET build_status='BLOCKED', build_error=$2, updated_at=CURRENT_TIMESTAMP
           WHERE id=$1 AND build_status='NOT_REQUESTED'`,
          [proposal.id, String(authorization.reason || authorization.code).slice(0, 1000)]
        );
        await client.query("COMMIT");
        this.lastRunAt = new Date().toISOString();
        this.lastResult = { started: 0, reconciled, reason: "build_approval_invalid", proposalId: proposal.id, code: authorization.code };
        this.lastError = null;
        return this.lastResult;
      }
      const started = await this.lifecycleRuntime.start({
        capability: capabilityName(proposal.target),
        goal: buildLifecycleGoal(proposal),
        reason: proposal.reason,
        constraints: [
          "Candidate only; never modify production or the capability registry.",
          "Use the configured isolated sandbox for tests and security checks.",
          "No deployment, merge, publication, credentials changes or additional spending.",
          "A human must review and explicitly approve any promotion."
        ],
        ownerUserId: Number(proposal.user_id),
        sourceProposalId: proposalLifecycleSourceId(proposal)
      });
      startedLifecycle = started;
      const lifecycleId = started.record?.id;
      if (!lifecycleId) throw new Error("Capability lifecycle did not return a durable lifecycle ID.");
      lifecycleLockKey = "irhcf-capability-lifecycle:" + String(lifecycleId);
      await client.query("SELECT pg_advisory_lock(1414677318, hashtext($1))", [lifecycleLockKey]);

      await client.query(
        `UPDATE self_improvement_proposals
         SET build_status='RUNNING', build_lifecycle_id=$2,
             build_requested_at=CURRENT_TIMESTAMP, build_error=NULL,
             updated_at=CURRENT_TIMESTAMP
         WHERE id=$1`,
        [proposal.id, lifecycleId]
      );
      await client.query("COMMIT");

      // Hold a PostgreSQL session advisory lock until this lifecycle finishes.
      // If this process dies, the connection closes and another worker can resume.
      this.watchCompletion(proposal.id, started.completion, client, lifecycleLockKey);
      client = null;

      this.lastRunAt = new Date().toISOString();
      this.lastResult = {
        started: 1, reconciled, proposalId: proposal.id,
        lifecycleId, reused: started.reused === true
      };
      this.lastError = null;
      return this.lastResult;
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      if (proposal?.id) {
        // The lifecycle is persisted through a separate pool connection. If the
        // queue transaction fails after lifecycle creation, recover its durable
        // ID instead of stranding an orphaned build or marking it permanently
        // BLOCKED. The sourceProposalId lookup is idempotent across restarts.
        let recoverable = startedLifecycle?.record?.id ? startedLifecycle : null;
        if (!recoverable && typeof this.lifecycleRuntime?.store?.findBySourceProposalId === "function") {
          try {
            const record = await this.lifecycleRuntime.store.findBySourceProposalId(proposalLifecycleSourceId(proposal));
            if (record?.id) recoverable = { record, reused: true };
          } catch (recoveryError) {
            this.logger.error?.("[SELF_IMPROVEMENT_BUILD] Lifecycle recovery lookup failed:", String(recoveryError?.message || recoveryError).slice(0, 500));
          }
        }

        if (recoverable?.record?.id) {
          await this.pool.query(
            `UPDATE self_improvement_proposals
             SET build_status='RUNNING', build_lifecycle_id=$2,
                 build_requested_at=COALESCE(build_requested_at,CURRENT_TIMESTAMP),
                 build_error=$3, updated_at=CURRENT_TIMESTAMP
             WHERE id=$1 AND build_status IN ('NOT_REQUESTED','RUNNING')`,
            [proposal.id, recoverable.record.id, String(error?.message || error).slice(0, 1000)]
          ).catch(recoveryError => {
            this.logger.error?.("[SELF_IMPROVEMENT_BUILD] Lifecycle link recovery failed:", String(recoveryError?.message || recoveryError).slice(0, 500));
          });

          // A terminal durable record can be reconciled immediately. An
          // in-progress record is left RUNNING for reconcileActive() on the
          // next tick, which is also the recovery path after process restart.
          if (recoverable.record.status && recoverable.record.status !== "running") {
            await this.persistOutcome(proposal.id, recoverable.record).catch(() => {});
          }
        } else {
          await this.pool.query(
            `UPDATE self_improvement_proposals
             SET build_status='BLOCKED', build_error=$2, updated_at=CURRENT_TIMESTAMP
             WHERE id=$1 AND build_status='NOT_REQUESTED'`,
            [proposal.id, String(error?.message || error).slice(0, 1000)]
          ).catch(() => {});
        }
      }
      this.lastRunAt = new Date().toISOString();
      this.lastError = String(error?.message || error).slice(0, 500);
      this.logger.error?.("[SELF_IMPROVEMENT_BUILD] Lifecycle start failed:", this.lastError);
      throw error;
    } finally {
      this.active = false;
      if (client && lifecycleLockKey) await client.query("SELECT pg_advisory_unlock(1414677318, hashtext($1))", [lifecycleLockKey]).catch(() => {});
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
    this.logger.info?.("[SELF_IMPROVEMENT_BUILD] Lifecycle candidate worker started.");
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
      providerConfigured: this.providerConfigured,
      localProviderConfigured: this.localProviderConfigured,
      sandboxConfigured: this.sandboxConfigured,
      allowBillableSandboxUsage: this.allowBillableSandboxUsage,
      pollIntervalMs: this.pollIntervalMs,
      maxProposalsPerDay: this.maxProposalsPerDay,
      emergencyStopActive: this.isEmergencyStopActive(),
      active: this.active,
      lastRunAt: this.lastRunAt,
      lastResult: this.lastResult,
      lastError: this.lastError
    };
  }
}

module.exports = { SelfImprovementBuildWorker, buildLifecycleGoal, capabilityName, candidateOutcome };
