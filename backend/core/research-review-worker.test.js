"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createResearchReviewWorker } = require("./research-review-worker");

const payload = {
  task_id: "c".repeat(64),
  source_url: "https://arxiv.org/abs/2601.12345",
  source_title: "Agent research paper",
  source_summary: "A paper abstract.",
  topics: ["agent-orchestration"],
  assigned_review_roles: ["agent-architecture-review"],
  execution_authorized: false,
  production_change_allowed: false
};

function repositoryStub(overrides = {}) {
  const calls = [];
  return {
    calls,
    async claimNext(workerId) {
      calls.push(["claim", workerId]);
      return { task_id: payload.task_id, payload, lease_token: "lease-token-123456789", attempts: 1 };
    },
    async complete(...args) { calls.push(["complete", ...args]); },
    async fail(...args) { calls.push(["fail", ...args]); },
    ...overrides
  };
}

test("worker remains disabled unless both server-side trust gates are enabled", async () => {
  const repository = repositoryStub();
  const worker = createResearchReviewWorker({
    repository, workerId: "research-worker-a",
    dispatchReviewJob: async () => ({ summary: "reviewed" })
  });
  const result = await worker.processNext();
  assert.equal(result.status, "disabled");
  assert.equal(repository.calls.length, 0);
});

test("trusted worker dispatches read-only review and persists result", async () => {
  const repository = repositoryStub();
  const worker = createResearchReviewWorker({
    repository, workerId: "research-worker-a",
    enabled: true, trustedWorker: true,
    onReviewComplete: async () => ({ status: "candidate_task_created", taskCreated: true, softwareFactoryTaskId: 99 }),
    dispatchReviewJob: async (job) => ({
      jobId: job.jobId,
      recommendation: "monitor",
      evidence: [job.source.url],
      implementationAuthorized: false
    })
  });
  const result = await worker.processNext();
  assert.equal(result.status, "completed");
  assert.equal(result.reviewCount, 1);
  assert.equal(result.autoBuild.taskCreated, true);
  const completion = repository.calls.find(call => call[0] === "complete");
  assert.ok(completion);
  assert.equal(completion[3].reviews[0].result.recommendation, "monitor");
  assert.equal(completion[3].autoBuild.softwareFactoryTaskId, 99);
});

test("worker schedules bounded retry after a specialist failure", async () => {
  const repository = repositoryStub();
  const worker = createResearchReviewWorker({
    repository, workerId: "research-worker-a",
    enabled: true, trustedWorker: true,
    dispatchReviewJob: async () => {
      const error = new Error("fetch failed");
      error.cause = { code: "ECONNREFUSED" };
      throw error;
    }
  });
  const result = await worker.processNext();
  assert.equal(result.status, "failed");
  assert.equal(result.retryScheduled, true);
  assert.equal(result.error, "Network request failed (ECONNREFUSED)");
  const failure = repository.calls.find(call => call[0] === "fail");
  assert.equal(failure[3], "Network request failed (ECONNREFUSED)");
  assert.equal(failure[4].retry, true);
});

test("opens a circuit on DNS failure and preserves the remaining queue", async () => {
  let now = 1000;
  let claims = 0;
  const repository = repositoryStub({
    async claimNext() {
      claims += 1;
      return { task_id: payload.task_id, payload, lease_token: "lease-token-123456789", attempts: 1 };
    }
  });
  const worker = createResearchReviewWorker({
    repository, workerId: "research-worker-a",
    enabled: true, trustedWorker: true,
    now: () => now,
    dispatchReviewJob: async () => {
      const error = new Error("fetch failed");
      error.cause = { code: "ENOTFOUND" };
      throw error;
    }
  });
  const failed = await worker.processNext();
  assert.equal(failed.status, "failed");
  assert.equal(failed.circuitOpen, true);
  assert.equal(failed.errorCode, "ENOTFOUND");
  const paused = await worker.processNext();
  assert.equal(paused.status, "paused");
  assert.equal(paused.reason, "local_model_network_unavailable");
  assert.equal(claims, 1);
  assert.equal(worker.getRuntimeState().networkFailureCount, 1);
  now += 15 * 60 * 1000;
  const retried = await worker.processNext();
  assert.equal(retried.status, "failed");
  assert.equal(claims, 2);
});

test("worker does not claim when no pending jobs exist", async () => {
  const repository = repositoryStub({ async claimNext() { return null; } });
  const worker = createResearchReviewWorker({
    repository, workerId: "research-worker-a",
    enabled: true, trustedWorker: true,
    dispatchReviewJob: async () => ({})
  });
  const result = await worker.processNext();
  assert.equal(result.status, "idle");
});

test("supervised polling starts only with explicit trust gates and can stop cleanly", async () => {
  const repository = repositoryStub({ async claimNext() { return null; } });
  const worker = createResearchReviewWorker({
    repository, workerId: "research-worker-a",
    enabled: true, trustedWorker: true, pollIntervalMs: 1000,
    dispatchReviewJob: async () => ({})
  });
  worker.start();
  assert.equal(worker.getRuntimeState().running, true);
  worker.stop();
  assert.equal(worker.getRuntimeState().running, false);
});

test("persists the reviewed recommendation bridge before acknowledging the queue item", async () => {
  const repository = repositoryStub();
  let persisted = null;
  const worker = createResearchReviewWorker({
    repository, workerId: "research-worker-a",
    enabled: true, trustedWorker: true,
    onReviewComplete: async (result) => { persisted = result; return { proposalsSaved: 1 }; },
    dispatchReviewJob: async () => ({
      recommendation: { decision: "implement", confidence: 0.9, target: "agent-runtime" },
      report: "evidence-backed review"
    })
  });
  const result = await worker.processNext();
  assert.equal(result.status, "completed");
  assert.equal(persisted.taskId, payload.task_id);
  assert.equal(persisted.source.url, payload.source_url);
  assert.equal(persisted.source.title, payload.source_title);
  assert.equal(repository.calls.findIndex(call => call[0] === "complete") > -1, true);
});

test("free-provider rate limits pause the worker and keep review tasks queued", async () => {
  const repository = repositoryStub({
    async claimNext() {
      return {
        task_id: payload.task_id,
        payload,
        lease_token: "lease-token-123456789",
        attempts: 5
      };
    }
  });
  const worker = createResearchReviewWorker({
    repository,
    workerId: "research-worker-rate-limit",
    enabled: true,
    trustedWorker: true,
    dispatchReviewJob: async () => {
      throw Object.assign(new Error("openrouter returned HTTP 429."), {
        status: 429,
        retryAfterSeconds: 180,
        provider: "openrouter"
      });
    }
  });
  const result = await worker.processNext();
  assert.equal(result.status, "rate_limited");
  assert.equal(result.retryScheduled, true);
  assert.equal(result.retryDelaySeconds, 180);
  assert.equal(result.circuitOpen, true);
  const failure = repository.calls.find(call => call[0] === "fail");
  assert.equal(failure[4].retry, true);
  assert.equal(failure[4].retryDelaySeconds, 180);
});

test("zero-cost provider cooldown does not terminally discard pending research", async () => {
  const repository = repositoryStub({
    async claimNext() {
      return {
        task_id: payload.task_id,
        payload,
        lease_token: "lease-token-123456789",
        attempts: 7
      };
    }
  });
  const worker = createResearchReviewWorker({
    repository,
    workerId: "research-worker-quota-pause",
    enabled: true,
    trustedWorker: true,
    dispatchReviewJob: async () => {
      throw Object.assign(new Error("No explicitly verified zero-cost AI provider is currently available."), {
        code: "ZERO_COST_PROVIDER_UNAVAILABLE"
      });
    }
  });
  const result = await worker.processNext();
  assert.equal(result.status, "provider_unavailable");
  assert.equal(result.retryScheduled, true);
  assert.equal(result.retryDelaySeconds, 60);
  const failure = repository.calls.find(call => call[0] === "fail");
  assert.equal(failure[4].retry, true);
  assert.equal(failure[4].retryDelaySeconds, 900);
});

test("requeues transient failures only when a zero-cost provider is available", async () => {
  let now = 1000000;
  let recoveryCalls = 0;
  const repository = repositoryStub({
    async requeueTransientFailures(limit) {
      recoveryCalls += 1;
      assert.equal(limit, 100);
      return { requeued: 2, taskIds: ["a".repeat(64), "b".repeat(64)] };
    }
  });
  const worker = createResearchReviewWorker({
    repository, workerId: "research-worker-recovery",
    enabled: true, trustedWorker: true,
    now: () => now,
    canDispatch: () => true,
    dispatchReviewJob: async job => ({ jobId: job.jobId, report: "read-only review" })
  });
  const first = await worker.processNext();
  assert.equal(first.status, "completed");
  assert.equal(first.requeuedFailedJobs, 2);
  await worker.processNext();
  assert.equal(recoveryCalls, 1);
  assert.equal(worker.getRuntimeState().lastRecoveryCount, 2);
});


test("providerFailures from aggregate provider errors preserve rate-limit backoff and safe diagnostics", async () => {
  const repository = repositoryStub();
  const worker = createResearchReviewWorker({
    repository,
    workerId: "research-worker-aggregate-rate-limit",
    enabled: true,
    trustedWorker: true,
    dispatchReviewJob: async () => {
      const error = new Error("All zero-cost AI providers are unavailable.");
      error.code = "AI_PROVIDERS_UNAVAILABLE";
      error.providerFailures = [
        { provider: "groq", code: "GROQ_PROVIDER_ERROR", status: 429, retryAfterSeconds: 95 },
        { provider: "gemini", code: "GEMINI_PROVIDER_TIMEOUT", status: 504, message: "private detail must not be exposed" }
      ];
      throw error;
    }
  });
  const result = await worker.processNext();
  assert.equal(result.status, "rate_limited");
  assert.equal(result.retryDelaySeconds, 95);
  assert.equal(result.errorCode, "AI_PROVIDERS_UNAVAILABLE");
  assert.deepEqual(result.providerFailures, [
    { provider: "groq", code: "GROQ_PROVIDER_ERROR", status: 429 },
    { provider: "gemini", code: "GEMINI_PROVIDER_TIMEOUT", status: 504 }
  ]);
  assert.doesNotMatch(JSON.stringify(result.providerFailures), /private detail/);
});
