"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { SelfImprovementBuildWorker, capabilityName, candidateOutcome } = require("./self-improvement-build-worker");

function proposalClient(calls) {
  return {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes("SELECT id,user_id,target")) {
        return { rows: [{
          id: "proposal-1", user_id: 7, target: "task reliability",
          reason: "Repeated worker crash", changes: [{ action: "add retry" }],
          evidence: [{ taskId: 42 }]
        }] };
      }
      return { rows: [] };
    },
    release() { calls.push({ sql: "RELEASE", params: [] }); }
  };
}

test("disabled lifecycle queue does not call the database or model provider", async () => {
  let connected = false;
  const worker = new SelfImprovementBuildWorker({
    pool: { query: async () => ({ rows: [] }), connect: async () => { connected = true; } }
  });
  assert.equal((await worker.tick()).skipped, true);
  assert.equal(connected, false);
  assert.equal(worker.getRuntimeState().authorized, false);
});

test("autonomous build monitor is active by default while execution remains fail-closed", async () => {
  let databaseTouched = false;
  const worker = new SelfImprovementBuildWorker({
    pool: {
      async query() { databaseTouched = true; return { rows: [] }; },
      async connect() { databaseTouched = true; throw new Error("must not connect"); }
    },
    logger: { info() {}, error() {} }
  });
  assert.equal(worker.enabled, true);
  assert.equal(worker.getRuntimeState().authorized, false);
  worker.start();
  assert.equal(worker.getRuntimeState().running, true);
  assert.equal(worker.getRuntimeState().disabledReason !== null, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(databaseTouched, false);
  worker.stop();
  assert.equal(worker.getRuntimeState().running, false);
});

test("enabled worker starts the real durable capability lifecycle for one proposal", async () => {
  const calls = [];
  const client = proposalClient(calls);
  let lifecycleRequest;
  let completionResolve;
  const completion = new Promise(resolve => { completionResolve = resolve; });
  const runtime = {
    store: { async get() { return null; } },
    async start(request) {
      lifecycleRequest = request;
      return { record: { id: "lifecycle-99", status: "running" }, completion };
    }
  };
  const pool = {
    async connect() { return client; },
    async query(sql, params = []) { calls.push({ sql, params }); return { rows: [] }; }
  };
  const worker = new SelfImprovementBuildWorker({
    pool, lifecycleRuntime: runtime, enabled: true,
    allowBillableProviderUsage: true, providerConfigured: true, sandboxConfigured: true, allowBillableSandboxUsage: true,
    sandboxHealthCheck: async () => ({ ready: true })
  });
  const result = await worker.tick();
  assert.deepEqual(result, { started: 1, reconciled: 0, proposalId: "proposal-1", lifecycleId: "lifecycle-99", reused: false });
  assert.equal(lifecycleRequest.sourceProposalId, "proposal-1");
  assert.equal(lifecycleRequest.ownerUserId, 7);
  assert.equal(lifecycleRequest.capability, "improvement_task_reliability");
  assert.match(lifecycleRequest.goal, /Observed evidence/);
  assert.ok(calls.some(call => call.sql.includes("build_lifecycle_id=$2")));
  assert.ok(calls.some(call => call.sql === "COMMIT"));
  completionResolve({ status: "blocked", artifacts: [{ kind: "unpublished_candidate" }] });
});

test("missing sandbox runner keeps autonomous candidate generation disabled", async () => {
  const worker = new SelfImprovementBuildWorker({
    pool: { query: async () => ({ rows: [] }), connect: async () => ({}) },
    lifecycleRuntime: { start: async () => ({}) },
    enabled: true, allowBillableProviderUsage: true,
    providerConfigured: true, sandboxConfigured: false
  });
  assert.match(worker.getRuntimeState().disabledReason, /sandbox runner/);
  assert.equal((await worker.tick()).skipped, true);
});

test("active lifecycle records are reconciled after a worker restart", async () => {
  const calls = [];
  const pool = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes("SELECT id,build_lifecycle_id")) return { rows: [{ id: "proposal-2", build_lifecycle_id: "life-2" }] };
      return { rows: [] };
    },
    async connect() { return { query: async () => ({ rows: [] }), release() {} }; }
  };
  const runtime = {
    store: { async get(id) {
      assert.equal(id, "life-2");
      return { id, status: "blocked", artifacts: [{ kind: "unpublished_candidate" }], blockers: [{ reason: "Human approval required" }] };
    } },
    start: async () => { throw new Error("No new proposal should be started"); }
  };
  const worker = new SelfImprovementBuildWorker({
    pool, lifecycleRuntime: runtime, enabled: true,
    allowBillableProviderUsage: true, providerConfigured: true, sandboxConfigured: true, allowBillableSandboxUsage: true,
    sandboxHealthCheck: async () => ({ ready: true })
  });
  const result = await worker.tick();
  assert.equal(result.reconciled, 1);
  assert.equal(result.started, 0);
  const update = calls.find(call => call.sql.includes("SET build_status=$2"));
  assert.equal(update.params[1], "RELEASE_BLOCKED");
});

test("unpublished candidates are independently assessed and fail closed without release evidence", () => {
  const blocked = candidateOutcome({ status: "blocked", artifacts: [{ kind: "unpublished_candidate" }] });
  assert.equal(blocked.status, "RELEASE_BLOCKED");
  assert.match(blocked.error, /Release readiness is blocked/);
  assert.equal(candidateOutcome({ status: "blocked", artifacts: [] }).status, "BLOCKED");
  assert.equal(candidateOutcome({ status: "failed", artifacts: [] }).status, "FAILED");
  const failedAfterArtifact = candidateOutcome({
    status: "failed",
    error: "Security review failed",
    artifacts: [{ kind: "unpublished_candidate" }]
  });
  assert.equal(failedAfterArtifact.status, "FAILED");
  assert.match(failedAfterArtifact.error, /Security review failed/);
});

test("candidateOutcome records objective approval without promoting or deploying", () => {
  const { REQUIRED_CI_CHECKS, stableSerialize } = require("./release-readiness-gate");
  const now = Date.now();
  const fresh = new Date(now - 1000).toISOString();
  const sha = "a".repeat(40);
  const keys = crypto.generateKeyPairSync("ed25519");
  const previousTrustKey = process.env.IRHCF_RELEASE_EVIDENCE_PUBLIC_KEY;
  process.env.IRHCF_RELEASE_EVIDENCE_PUBLIC_KEY = keys.publicKey.export({ type: "spki", format: "pem" });
  try {
    const releaseEvidence = {
      ciChecks: REQUIRED_CI_CHECKS.map(name => ({ name, status: "success", commitSha: sha, completedAt: fresh })),
      testSuites: Object.fromEntries(["unit", "integration", "security", "build"].map(name =>
        [name, { status: "passed", commitSha: sha }]
      )),
      securityAudit: { status: "passed", commitSha: sha, criticalFindings: 0, highFindings: 0, completedAt: fresh },
      costPolicy: { zeroCostConfirmed: true, billableOperations: 0, unapprovedCharges: 0 },
      artifacts: [{ name: "candidate.tar.gz", verified: true, content: "candidate archive", bytes: Buffer.byteLength("candidate archive"), sha256: crypto.createHash("sha256").update("candidate archive").digest("hex") }],
      stagingHealth: { status: "healthy", verified: true, commitSha: sha, checkedAt: fresh },
      rollback: { verified: true, strategy: "Restore previous immutable release and verify service health." }
    };
    releaseEvidence.attestation = {
      algorithm: "ed25519",
      signature: crypto.sign(null, Buffer.from(stableSerialize(releaseEvidence), "utf8"), keys.privateKey).toString("base64")
    };
    const record = {
      status: "blocked",
      commitSha: sha,
      artifacts: [{ kind: "unpublished_candidate" }],
      releaseEvidence
    };
    const outcome = candidateOutcome(record);
    assert.equal(outcome.status, "RELEASE_READINESS_APPROVED");
    assert.equal(outcome.releaseAssessment.approved, true);
    assert.match(outcome.error, /no promotion or deployment/i);
  } finally {
    if (previousTrustKey === undefined) delete process.env.IRHCF_RELEASE_EVIDENCE_PUBLIC_KEY;
    else process.env.IRHCF_RELEASE_EVIDENCE_PUBLIC_KEY = previousTrustKey;
  }
});

test("persists the complete release assessment as durable JSON evidence", async () => {
  const calls = [];
  const worker = new SelfImprovementBuildWorker({
    pool: {
      async query(sql, params) { calls.push({ sql, params }); return { rows: [] }; },
      async connect() { throw new Error("not used"); }
    }
  });
  const record = { status: "blocked", commitSha: "a".repeat(40), artifacts: [{ kind: "unpublished_candidate" }] };
  const outcome = await worker.persistOutcome("proposal-evidence", record);
  const update = calls.find(call => call.sql.includes("build_evidence=$4::jsonb"));
  assert.ok(update);
  assert.equal(update.params[1], "RELEASE_BLOCKED");
  assert.deepEqual(JSON.parse(update.params[3]), outcome.releaseAssessment);
  assert.equal(outcome.releaseAssessment.failures.includes("CI_EVIDENCE_FRESH_AND_REVISION_BOUND"), true);
});

test("capability names are normalized and bounded", () => {
  assert.match(capabilityName("Video Editing / Kinyarwanda"), /^improvement_[a-z0-9_]+$/);
  assert.ok(capabilityName("x").length <= 64);
});

test("unhealthy sandbox prevents all lifecycle model work and proposal claiming", async () => {
  let databaseTouched = false;
  let lifecycleStarted = false;
  const worker = new SelfImprovementBuildWorker({
    pool: {
      async query() { databaseTouched = true; return { rows: [] }; },
      async connect() { databaseTouched = true; throw new Error("must not connect"); }
    },
    lifecycleRuntime: { async start() { lifecycleStarted = true; } },
    enabled: true, allowBillableProviderUsage: true,
    providerConfigured: true, sandboxConfigured: true, allowBillableSandboxUsage: true,
    sandboxHealthCheck: async () => ({ ready: false, reason: "runner unavailable" })
  });
  const result = await worker.tick();
  assert.equal(result.reason, "sandbox_not_ready");
  assert.equal(databaseTouched, false);
  assert.equal(lifecycleStarted, false);
});

test("reused lifecycle completion is observed and persisted for human review", async () => {
  const calls = []; const client = proposalClient(calls);
  const existing = { id: "life-existing", status: "running" };
  const pool = { async connect() { return client; }, async query(sql, params = []) { calls.push({ sql, params }); return { rows: [] }; } };
  const worker = new SelfImprovementBuildWorker({
    pool, lifecycleRuntime: { store: { async get() { return existing; } }, async start() { return { record: existing, completion: Promise.resolve({ status: "blocked", artifacts: [{ kind: "unpublished_candidate" }] }), reused: true }; } },
    enabled: true, allowBillableProviderUsage: true, providerConfigured: true, sandboxConfigured: true, allowBillableSandboxUsage: true,
    sandboxHealthCheck: async () => ({ ready: true })
  });
  const result = await worker.tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(result.reused, true);
  const outcome = calls.find(call => call.sql.includes("SET build_status=$2"));
  assert.equal(outcome.params[1], "RELEASE_BLOCKED");
  assert.ok(calls.some(call => call.sql.includes("SET build_status=")));
});

test("configured local model is not treated as zero-cost without explicit confirmation", () => {
  const worker = new SelfImprovementBuildWorker({
    pool: {
      query: async () => ({ rows: [] }),
      connect: async () => ({ query: async () => ({ rows: [] }), release() {} })
    },
    lifecycleRuntime: { start: async () => ({ completion: Promise.resolve({}) }) },
    enabled: true,
    providerConfigured: true,
    localProviderConfigured: false,
    allowBillableProviderUsage: false,
    sandboxConfigured: true,
    allowZeroCostSandboxUsage: true,
    sandboxHealthCheck: async () => ({ ready: true })
  });
  assert.equal(worker.isAuthorized, false);
  assert.match(worker.disabledReason, /IRHCF_LOCAL_LLM_ZERO_COST_CONFIRMED/);
});

test("configured local model permits candidate builds without billable-provider approval", async () => {
  const calls = [];
  const client = proposalClient(calls);
  let lifecycleStarted = false;
  const worker = new SelfImprovementBuildWorker({
    pool: {
      async connect() { return client; },
      async query(sql, params = []) { calls.push({ sql, params }); return { rows: [] }; }
    },
    lifecycleRuntime: {
      store: { async get() { return null; } },
      async start() { lifecycleStarted = true; return { record: { id: "local-life", status: "running" }, completion: new Promise(() => {}) }; }
    },
    enabled: true, providerConfigured: true, localProviderConfigured: true,
    allowBillableProviderUsage: false, sandboxConfigured: true, allowBillableSandboxUsage: true,
    sandboxHealthCheck: async () => ({ ready: true })
  });
  assert.equal(worker.getRuntimeState().authorized, true);
  const result = await worker.tick();
  assert.equal(result.started, 1);
  assert.equal(lifecycleStarted, true);
});


test("daily proposal budget is database-serialized and prevents extra candidate builds", async () => {
  let connectCalls = 0;
  let lifecycleStarted = false;
  const transactionQueries = [];
  const client = {
    async query(sql) {
      transactionQueries.push(sql);
      if (sql.includes("COUNT(*)::int AS count")) return { rows: [{ count: 1 }] };
      return { rows: [] };
    },
    release() {}
  };
  const pool = {
    async query(sql) {
      if (sql.includes("SELECT id,build_lifecycle_id")) return { rows: [] };
      return { rows: [] };
    },
    async connect() { connectCalls += 1; return client; }
  };
  const worker = new SelfImprovementBuildWorker({
    pool,
    lifecycleRuntime: { store: { async get() { return null; } }, async start() { lifecycleStarted = true; } },
    enabled: true, providerConfigured: true, localProviderConfigured: true,
    sandboxConfigured: true, allowBillableSandboxUsage: true, maxProposalsPerDay: 1,
    sandboxHealthCheck: async () => ({ ready: true })
  });
  const result = await worker.tick();
  assert.equal(result.reason, "daily_build_budget_exhausted");
  assert.equal(result.proposalsStarted, 1);
  assert.equal(connectCalls, 1);
  assert.equal(lifecycleStarted, false);
  const lockIndex = transactionQueries.findIndex(sql => sql.includes("pg_advisory_xact_lock"));
  const budgetIndex = transactionQueries.findIndex(sql => sql.includes("COUNT(*)::int AS count"));
  assert.ok(lockIndex >= 0, "worker must acquire the database-wide budget lock");
  assert.ok(budgetIndex > lockIndex, "budget must be counted only after acquiring the lock");
  const budgetSql = transactionQueries[budgetIndex];
  assert.match(budgetSql, /RELEASE_BLOCKED/);
  assert.match(budgetSql, /RELEASE_READINESS_APPROVED/);
  assert.ok(transactionQueries.includes("COMMIT"));
});

test("zero daily proposal budget disables autonomous candidate building", async () => {
  let healthChecks = 0;
  const worker = new SelfImprovementBuildWorker({
    pool: { query: async () => ({ rows: [] }), connect: async () => { throw new Error("must not connect"); } },
    lifecycleRuntime: { start: async () => { throw new Error("must not start"); } },
    enabled: true, providerConfigured: true, localProviderConfigured: true,
    sandboxConfigured: true, allowBillableSandboxUsage: true, maxProposalsPerDay: 0,
    sandboxHealthCheck: async () => { healthChecks += 1; return { ready: true }; }
  });
  assert.match(worker.getRuntimeState().disabledReason, /budget is set to zero/);
  assert.equal((await worker.tick()).skipped, true);
  assert.equal(healthChecks, 0);
});


test("durable lifecycle is relinked when proposal transaction fails after lifecycle creation", async () => {
  const proposal = {
    id: "proposal-recovery", user_id: 9, target: "recovery",
    reason: "Recover a crash window", changes: [], evidence: []
  };
  const calls = [];
  const client = {
    async query(sql) {
      calls.push({ scope: "transaction", sql });
      if (sql.includes("SELECT id,user_id,target")) return { rows: [proposal] };
      if (sql.includes("UPDATE self_improvement_proposals")) throw new Error("connection lost during queue update");
      return { rows: [] };
    },
    release() {}
  };
  const recoveredRecord = { id: "life-recovered", status: "running" };
  const pool = {
    async connect() { return client; },
    async query(sql, params = []) {
      calls.push({ scope: "pool", sql, params });
      return { rows: [] };
    }
  };
  const worker = new SelfImprovementBuildWorker({
    pool,
    lifecycleRuntime: {
      store: { async get() { return recoveredRecord; }, async findBySourceProposalId(id) {
        assert.equal(id, proposal.id);
        return recoveredRecord;
      } },
      async start() { return { record: recoveredRecord, completion: new Promise(() => {}) }; }
    },
    enabled: true, providerConfigured: true, localProviderConfigured: true,
    sandboxConfigured: true, allowBillableSandboxUsage: true, sandboxHealthCheck: async () => ({ ready: true }),
    logger: { error() {} }
  });

  await assert.rejects(worker.tick(), /connection lost during queue update/);
  const relink = calls.find(call => call.scope === "pool" && call.sql.includes("SET build_status='RUNNING'"));
  assert.ok(relink, "recovery must relink the durable lifecycle");
  assert.deepEqual(relink.params.slice(0, 2), [proposal.id, recoveredRecord.id]);
  assert.equal(calls.some(call => call.scope === "pool" && call.sql.includes("SET build_status='BLOCKED'")), false);
});

test("lifecycle created before an error is recovered from the durable proposal index", async () => {
  const calls = [];
  const client = {
    async query(sql) {
      if (sql.includes("SELECT id,user_id,target")) return { rows: [{
        id: "proposal-created-before-error", user_id: 4, target: "retry",
        reason: "test", changes: [], evidence: []
      }] };
      return { rows: [] };
    },
    release() {}
  };
  const record = { id: "life-indexed", status: "running" };
  const pool = {
    async connect() { return client; },
    async query(sql, params = []) { calls.push({ sql, params }); return { rows: [] }; }
  };
  const worker = new SelfImprovementBuildWorker({
    pool,
    lifecycleRuntime: {
      store: { async get() { return record; }, async findBySourceProposalId() { return record; } },
      async start() { throw new Error("start response interrupted"); }
    },
    enabled: true, providerConfigured: true, localProviderConfigured: true,
    sandboxConfigured: true, allowBillableSandboxUsage: true, sandboxHealthCheck: async () => ({ ready: true }),
    logger: { error() {} }
  });
  await assert.rejects(worker.tick(), /start response interrupted/);
  const relink = calls.find(call => call.sql.includes("SET build_status='RUNNING'"));
  assert.ok(relink);
  assert.equal(relink.params[1], record.id);
  assert.equal(calls.some(call => call.sql.includes("SET build_status='BLOCKED'")), false);
});


test("missing durable lifecycle checkpoint fails closed instead of remaining RUNNING forever", async () => {
  const calls = [];
  const pool = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes("SELECT id,build_lifecycle_id")) {
        return { rows: [{ id: "proposal-orphan", build_lifecycle_id: "life-missing" }] };
      }
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql, params = []) { calls.push({ sql, params }); return { rows: [] }; },
        release() {}
      };
    }
  };
  const worker = new SelfImprovementBuildWorker({
    pool,
    lifecycleRuntime: {
      store: { async get(id) { assert.equal(id, "life-missing"); return null; } },
      async start() { throw new Error("must not start a replacement lifecycle"); }
    },
    enabled: true, providerConfigured: true, localProviderConfigured: true,
    sandboxConfigured: true, allowBillableSandboxUsage: true, sandboxHealthCheck: async () => ({ ready: true }),
    logger: { error() {} }
  });
  const result = await worker.tick();
  assert.equal(result.reconciled, 1);
  const failed = calls.find(call => call.sql.includes("SET build_status='FAILED'"));
  assert.ok(failed);
  assert.deepEqual(failed.params, ["proposal-orphan", "life-missing"]);
  assert.equal(calls.some(call => call.sql.includes("SELECT id,user_id,target")), true);
});


test("stale in-progress lifecycle is resumed from its durable checkpoint instead of being abandoned", async () => {
  const calls = []; let resumed = null;
  const pool = {
    async query(sql, params = []) { calls.push({ sql, params }); if (sql.includes("SELECT id,build_lifecycle_id")) return { rows: [{ id: "proposal-stale", build_lifecycle_id: "life-stale" }] }; return { rows: [] }; },
    async connect() { return { async query(sql) { return sql.includes("pg_try_advisory_lock") ? { rows: [{ locked: true }] } : { rows: [] }; }, release() {} }; }
  };
  const record = { id: "life-stale", status: "running", capability: "improvement_test", goal: "Resume test", sourceProposalId: "proposal-stale", constraints: [], blockers: [] };
  const worker = new SelfImprovementBuildWorker({
    pool, lifecycleRuntime: { store: { async get() { return record; } }, resume(checkpoint) { resumed = checkpoint; return { record, completion: Promise.resolve({ status: "blocked", artifacts: [] }) }; }, async start() { throw new Error("must resume the existing lifecycle, not create a new one"); } },
    enabled: true, providerConfigured: true, localProviderConfigured: true, sandboxConfigured: true, allowBillableSandboxUsage: true,
    sandboxHealthCheck: async () => ({ ready: true }), logger: { error() {} }
  });
  const result = await worker.tick();
  assert.equal(result.reconciled, 1);
  assert.equal(resumed.sourceProposalId, "proposal-stale");
  assert.equal(resumed.capability, "improvement_test");
  assert.equal(calls.some(call => call.sql.includes("SET build_status=$2") && call.params[1] === "FAILED"), false);
});
test("local model still requires explicit approval before billable sandbox execution", async () => {
  let healthChecks = 0;
  const worker = new SelfImprovementBuildWorker({
    pool: { query: async () => ({ rows: [] }), connect: async () => { throw new Error("must not connect"); } },
    lifecycleRuntime: { start: async () => { throw new Error("must not start"); } },
    enabled: true, providerConfigured: true, localProviderConfigured: true, sandboxConfigured: true,
    sandboxHealthCheck: async () => { healthChecks += 1; return { ready: true }; }
  });
  assert.match(worker.getRuntimeState().disabledReason, /zero-cost sandbox confirmation or billable sandbox approval/);
  assert.equal((await worker.tick()).skipped, true);
  assert.equal(healthChecks, 0);
});


test("explicitly confirmed zero-cost sandbox permits local-only candidate building without billable approvals", async () => {
  const calls = [];
  const client = proposalClient(calls);
  let lifecycleStarted = false;
  const worker = new SelfImprovementBuildWorker({
    pool: {
      async connect() { return client; },
      async query(sql, params = []) { calls.push({ sql, params }); return { rows: [] }; }
    },
    lifecycleRuntime: {
      store: { async get() { return null; } },
      async start(request) {
        lifecycleStarted = true;
        assert.match(request.goal, /isolated sandbox/);
        return { record: { id: "free-life", status: "running" }, completion: new Promise(() => {}) };
      }
    },
    enabled: true,
    providerConfigured: true,
    localProviderConfigured: true,
    allowBillableProviderUsage: false,
    sandboxConfigured: true,
    allowBillableSandboxUsage: false,
    allowZeroCostSandboxUsage: true,
    sandboxHealthCheck: async () => ({ ready: true, costMode: "zero" })
  });
  assert.equal(worker.getRuntimeState().authorized, true);
  assert.equal(worker.getRuntimeState().allowZeroCostSandboxUsage, true);
  const result = await worker.tick();
  assert.equal(result.started, 1);
  assert.equal(lifecycleStarted, true);
});
