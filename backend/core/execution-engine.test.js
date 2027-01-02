"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { ExecutionEngine, boundedProviderTimeout } = require("./execution-engine");

function registry(adapters, execute) {
  return {
    findForAction() { return adapters; },
    async execute(request) { return execute(request); },
    list() { return adapters; }
  };
}

const request = {
  action: "generate_text",
  capabilities: ["response_generation"],
  input: { messages: [{ role: "user", content: "Hello" }] }
};

test("provider execution deadline is bounded and configurable", () => {
  assert.equal(boundedProviderTimeout(undefined), 25000);
  assert.equal(boundedProviderTimeout(500), 1000);
  assert.equal(boundedProviderTimeout(5000), 5000);
  assert.equal(boundedProviderTimeout(999999), 120000);
});

test("slow provider times out and engine fails over to the next eligible adapter", async () => {
  const adapters = [
    { name: "gemini-text", provider: "gemini" },
    { name: "groq-text", provider: "groq" }
  ];
  let aborted = false;
  const engine = new ExecutionEngine({
    adapterRegistry: registry(adapters, async ({ adapter, metadata }) => {
      if (adapter === "gemini-text") {
        metadata.signal.addEventListener("abort", () => { aborted = true; }, { once: true });
        return new Promise(() => {});
      }
      return { provider: "groq", result: { choices: [{ message: { content: "A complete answer." } }] } };
    }),
    providerTimeoutMs: 1000
  });
  const result = await engine.execute(request);
  assert.equal(result.provider, "groq");
  assert.equal(result.attempts, 2);
  assert.equal(result.attemptedAdapters[0], "gemini-text");
  assert.equal(aborted, true, "timed-out upstream provider must receive an abort signal");
});

test("provider timeout is reported as a retryable adapter failure when all providers stall", async () => {
  const adapters = [{ name: "gemini-text", provider: "gemini" }];
  const engine = new ExecutionEngine({
    adapterRegistry: registry(adapters, () => new Promise(() => {})),
    providerTimeoutMs: 1000
  });
  await assert.rejects(engine.execute(request), error => {
    assert.equal(error.code, "ALL_ADAPTERS_FAILED");
    assert.equal(error.failures[0].code, "PROVIDER_EXECUTION_TIMEOUT");
    return true;
  });
});

test("provider failures do not bypass the execution authorization gate", async () => {
  const engine = new ExecutionEngine({
    adapterRegistry: registry([{ name: "account-text", provider: "local" }], async () => ({ result: "ok" })),
    providerTimeoutMs: 1000
  });
  await assert.rejects(engine.execute({
    action: "account_action",
    capabilities: ["account_control", "task_execution"],
    authorized: false
  }), error => error.code === "AUTHORIZATION_REQUIRED");
});


test("zero-cost execution falls back only to explicitly verified free-quota providers", async () => {
  const adapters = [
    { name: "local-text", provider: "local" },
    { name: "groq-text", provider: "groq" },
    { name: "gemini-text", provider: "gemini" }
  ];
  const attempted = [];
  const engine = new ExecutionEngine({
    costPolicyEnv: {
      IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:11434",
      IRHCF_LOCAL_LLM_MODEL: "test-model",
      IRHCF_GROQ_COST_CLASS: "free_quota",
      IRHCF_GROQ_FREE_QUOTA_AVAILABLE: "true",
      IRHCF_GROQ_TERMS_VERIFIED: "true",
      IRHCF_GEMINI_COST_CLASS: "paid",
      IRHCF_GEMINI_FREE_QUOTA_AVAILABLE: "true",
      IRHCF_GEMINI_TERMS_VERIFIED: "true"
    },
    adapterRegistry: registry(adapters, async ({ adapter }) => {
      attempted.push(adapter);
      if (adapter === "local-text") { const error = new Error("local model unavailable"); error.retryable = true; throw error; }
      return { provider: "groq", result: { choices: [{ message: { content: "free result" } }] } };
    })
  });
  const result = await engine.execute({
    ...request,
    metadata: { zeroCostOnly: true, researchAutoBuild: { enabled: true } }
  });
  assert.deepEqual(attempted, ["local-text", "groq-text"]);
  assert.equal(result.provider, "groq");
});

test("zero-cost execution fails closed when no verified free-quota adapter exists", async () => {
  const adapters = [
    { name: "groq-text", provider: "groq" },
    { name: "gemini-text", provider: "gemini" }
  ];
  let calls = 0;
  const engine = new ExecutionEngine({
    costPolicyEnv: {
      IRHCF_GROQ_COST_CLASS: "free_quota",
      IRHCF_GROQ_FREE_QUOTA_AVAILABLE: "true",
      IRHCF_GROQ_TERMS_VERIFIED: "false",
      IRHCF_GEMINI_COST_CLASS: "paid",
      IRHCF_GEMINI_FREE_QUOTA_AVAILABLE: "true",
      IRHCF_GEMINI_TERMS_VERIFIED: "true"
    },
    adapterRegistry: registry(adapters, async () => { calls += 1; return { result: "must not run" }; })
  });
  await assert.rejects(engine.execute({
    ...request,
    metadata: { zeroCostOnly: true }
  }), error => error.code === "ADAPTER_UNAVAILABLE");
  assert.equal(calls, 0);
});


test("quota-exhausted provider is skipped on subsequent requests while other providers continue", async () => {
  let groqCalls = 0;
  let geminiCalls = 0;
  const adapters = [
    { name: "groq-text", provider: "groq" },
    { name: "gemini-text", provider: "gemini" }
  ];
  const engine = new ExecutionEngine({
    adapterRegistry: registry(adapters, async ({ adapter }) => {
      if (adapter === "groq-text") {
        groqCalls += 1;
        const error = new Error("Groq quota exceeded");
        error.status = 429;
        error.retryAfterSeconds = 120;
        throw error;
      }
      geminiCalls += 1;
      return { provider: "gemini", result: { choices: [{ message: { content: "fallback answer" } }] } };
    }),
    providerTimeoutMs: 1000
  });

  const first = await engine.execute(request);
  assert.equal(first.provider, "gemini");
  assert.equal(groqCalls, 1);
  assert.equal(geminiCalls, 1);

  const second = await engine.execute(request);
  assert.equal(second.provider, "gemini");
  assert.equal(groqCalls, 1, "cooling provider must not be called again");
  assert.equal(geminiCalls, 2);
});

test("engine reports retry timing instead of hammering providers when all are cooling down", async () => {
  const adapters = [{ name: "groq-text", provider: "groq" }];
  const engine = new ExecutionEngine({
    adapterRegistry: registry(adapters, async () => {
      const error = new Error("rate limit exceeded");
      error.status = 429;
      throw error;
    }),
    providerTimeoutMs: 1000
  });
  await assert.rejects(engine.execute(request), error => error.code === "ALL_ADAPTERS_FAILED");
  await assert.rejects(engine.execute(request), error => {
    assert.equal(error.code, "ALL_PROVIDERS_COOLDOWN");
    assert.ok(error.retryAfterMs > 0);
    assert.equal(error.providerStatuses[0].provider, "groq");
    return true;
  });
});

test("non-retryable provider errors stop immediately without cross-provider fallback", async () => {
  const attempted = [];
  const adapters = [{ name: "groq-text", provider: "groq" }, { name: "gemini-text", provider: "gemini" }];
  const engine = new ExecutionEngine({
    adapterRegistry: registry(adapters, async ({ adapter }) => {
      attempted.push(adapter);
      const error = new Error("Invalid request: unsupported parameter");
      error.status = 400;
      throw error;
    }),
    providerTimeoutMs: 1000
  });
  await assert.rejects(engine.execute(request), error => {
    assert.equal(error.code, "ALL_ADAPTERS_FAILED");
    assert.equal(error.failures.length, 1);
    assert.equal(error.failures[0].status, 400);
    return true;
  });
  assert.deepEqual(attempted, ["groq-text"]);
});

test("explicitly retryable provider errors may fail over", async () => {
  const attempted = [];
  const adapters = [{ name: "groq-text", provider: "groq" }, { name: "gemini-text", provider: "gemini" }];
  const engine = new ExecutionEngine({
    adapterRegistry: registry(adapters, async ({ adapter }) => {
      attempted.push(adapter);
      if (adapter === "groq-text") {
        const error = new Error("Temporary upstream connection reset");
        error.retryable = true;
        throw error;
      }
      return { provider: "gemini", result: { choices: [{ message: { content: "Recovered answer." } }] } };
    }),
    providerTimeoutMs: 1000
  });
  const result = await engine.execute(request);
  assert.equal(result.provider, "gemini");
  assert.deepEqual(attempted, ["groq-text", "gemini-text"]);
});
