"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createNkwasibweUniversalAIProvider,
  createExecutionEngineUniversalAIProvider,
  selectCandidates,
  validateMessages
} = require("./nkwasibwe-universal-ai-provider");

const env = {
  IRHCF_ZERO_COST_MODE: "true",
  IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:8080/v1",
  IRHCF_LOCAL_LLM_MODEL: "test-model"
};

test("Nkwasibwe provider exposes a capability union and selects a compatible free local model", () => {
  const engine = createNkwasibweUniversalAIProvider({
    env,
    providers: [
      { name: "local", capabilities: ["text", "reasoning"], execute: async () => "local answer" },
      { name: "openai", costClass: "paid", capabilities: ["text", "reasoning", "vision"], execute: async () => "paid answer" }
    ]
  });
  assert.equal(engine.id, "nkwasibwe-universal-ai");
  assert.deepEqual(engine.listProviders().map((item) => item.name), ["local", "openai"]);
  assert.equal(engine.listProviders().find((item) => item.name === "openai").allowedByBudget, false);
  assert.equal(engine.select({ task: "reasoning" }).candidates[0].name, "local");
});

test("external free-quota providers require both quota and terms confirmation", () => {
  const candidates = selectCandidates({
    env,
    task: "general",
    providers: [
      { name: "groq", costClass: "free_quota", freeQuotaAvailable: true, termsVerified: false, capabilities: ["text"], execute: async () => "x" },
      { name: "gemini", costClass: "free_quota", freeQuotaAvailable: true, termsVerified: true, capabilities: ["text"], execute: async () => "y" }
    ]
  });
  assert.deepEqual(candidates.candidates.map((item) => item.name), ["gemini"]);
});

test("provider failover occurs without inventing an answer and reports provider attribution", async () => {
  const engine = createNkwasibweUniversalAIProvider({
    env,
    logger: { warn() {} },
    providers: [
      { name: "local", capabilities: ["text"], priority: 1, execute: async () => { throw Object.assign(new Error("down"), { code: "LOCAL_DOWN" }); } },
      { name: "groq", costClass: "free_quota", freeQuotaAvailable: true, termsVerified: true, capabilities: ["text"], priority: 2, execute: async () => ({ text: "fallback answer", model: "groq-test" }) }
    ]
  });
  const result = await engine.generate({ messages: [{ role: "user", content: "hello" }] });
  assert.equal(result.text, "fallback answer");
  assert.equal(result.selectedProvider, "groq");
  assert.equal(result.failoverCount, 1);
  assert.deepEqual(result.failedProviders, [{ provider: "local", code: "LOCAL_DOWN" }]);
});

test("requested provider is preferred but still cannot bypass the zero-cost gate", async () => {
  const engine = createNkwasibweUniversalAIProvider({
    env,
    logger: { warn() {} },
    providers: [
      { name: "local", capabilities: ["text"], execute: async () => "local" },
      { name: "openai", costClass: "paid", capabilities: ["text"], execute: async () => "paid" }
    ]
  });
  const result = await engine.generate({ messages: [{ role: "user", content: "hello" }], provider: "openai" });
  assert.equal(result.selectedProvider, "local");
});

test("invalid messages and missing capabilities fail closed", async () => {
  assert.throws(() => validateMessages([]), { code: "IRHCF_AI_INVALID_MESSAGES" });
  const engine = createNkwasibweUniversalAIProvider({ env, providers: [
    { name: "local", capabilities: ["text"], execute: async () => "local" }
  ] });
  await assert.rejects(engine.generate({
    messages: [{ role: "user", content: "show me an image" }],
    task: "image"
  }), { code: "IRHCF_AI_NO_ELIGIBLE_PROVIDER" });
});

test("invalid, empty and oversized provider outputs are not accepted", async () => {
  const engine = createNkwasibweUniversalAIProvider({ env, logger: { warn() {} }, providers: [
    { name: "local", capabilities: ["text"], execute: async () => " " }
  ] });
  await assert.rejects(engine.generate({ messages: [{ role: "user", content: "hello" }] }), {
    code: "IRHCF_AI_ALL_PROVIDERS_FAILED"
  });
});


test("backend router starts without a phone runtime or any mandatory provider SDK", async () => {
  const engine = createNkwasibweUniversalAIProvider({ env, providers: [], logger: { warn() {} } });
  assert.equal(engine.id, "nkwasibwe-universal-ai");
  assert.deepEqual(engine.listProviders(), []);
  await assert.rejects(engine.generate({
    messages: [{ role: "user", content: "Run a reasoning task." }],
    task: "reasoning"
  }), { code: "IRHCF_AI_NO_ELIGIBLE_PROVIDER" });
});


test("universal provider delegates to the existing ExecutionEngine without a second registry", async () => {
  const calls = [];
  const executionEngine = {
    listAdapters: () => [
      { name: "local-text", provider: "local", enabled: true, actions: ["generate_text"], metadata: { costClass: "free_local" } },
      { name: "groq-text", provider: "groq", enabled: true, actions: ["generate_text"], metadata: { costClass: "free_quota" } },
      { name: "vision", provider: "local", enabled: true, actions: ["analyze_image"] }
    ],
    execute: async request => {
      calls.push(request);
      return {
        executionId: "exec-test",
        adapter: "local-text",
        provider: "local",
        result: { choices: [{ message: { content: "central engine answer" } }] },
        attempts: 1,
        attemptedAdapters: ["local-text"]
      };
    }
  };
  const { createExecutionEngineUniversalAIProvider } = require("./nkwasibwe-universal-ai-provider");
  const universal = createExecutionEngineUniversalAIProvider({ executionEngine, env });
  assert.deepEqual(universal.listProviders().map(item => item.name), ["local"], "unverified cloud quota must not be advertised as eligible");
  const result = await universal.generate({
    messages: [{ role: "user", content: "hello" }],
    options: { zeroCostOnly: false, temperature: 0.2 }
  });
  assert.equal(result.text, "central engine answer");
  assert.equal(result.selectedProvider, "local");
  assert.equal(result.executionId, "exec-test");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, "generate_text");
  assert.equal(calls[0].metadata.zeroCostOnly, true, "caller options must not disable the no-charge policy");
  assert.equal(calls[0].input.options.temperature, 0.2);
  await assert.rejects(universal.generate({
    messages: [{ role: "user", content: "see this picture" }],
    task: "vision"
  }), { code: "IRHCF_AI_CAPABILITY_UNAVAILABLE" });
});


test("universal facade uses the real IRHCF registry, budget gate and failover engine", async () => {
  const { AdapterRegistry } = require("./adapter-registry");
  const { ExecutionEngine } = require("./execution-engine");
  const { registerTextProviders } = require("./provider-adapters");
  const registry = new AdapterRegistry();
  const env = {
    IRHCF_ZERO_COST_MODE: "true",
    IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:8080/v1",
    IRHCF_LOCAL_LLM_MODEL: "test-local",
    IRHCF_GROQ_COST_CLASS: "free_quota",
    IRHCF_GROQ_FREE_QUOTA_AVAILABLE: "true",
    IRHCF_GROQ_TERMS_VERIFIED: "true"
  };
  registerTextProviders(registry, {
    local: {
      execute: async () => { throw Object.assign(new Error("local endpoint unavailable"), { code: "LOCAL_DOWN" }); }
    },
    groq: {
      costClass: "free_quota",
      freeQuotaAvailable: true,
      termsVerified: true,
      execute: async () => ({ choices: [{ message: { content: "verified fallback" } }] })
    },
    openai: {
      costClass: "paid",
      execute: async () => ({ choices: [{ message: { content: "must never run" } }] })
    }
  }, { env });
  const engine = new ExecutionEngine({ adapterRegistry: registry, costPolicyEnv: env });
  const { createExecutionEngineUniversalAIProvider } = require("./nkwasibwe-universal-ai-provider");
  const universal = createExecutionEngineUniversalAIProvider({ executionEngine: engine, env });
  let result;
  try {
    result = await universal.generate({
      messages: [{ role: "user", content: "test central routing" }],
      options: { zeroCostOnly: true }
    });
  } catch (error) {
    assert.fail(JSON.stringify({ code: error.code, failures: error.failures, message: error.message }));
  }
  assert.equal(result.text, "verified fallback");
  assert.equal(result.selectedProvider, "groq");
  assert.equal(result.attempts, 2);
  assert.deepEqual(result.attemptedAdapters, ["local-text", "groq-text"]);
  assert.equal(registry.get("openai-text"), null, "paid provider must not be registered in zero-cost mode");
});


test("universal execution bridge enforces zero-cost filtering through the real ExecutionEngine", async () => {
  const { AdapterRegistry } = require("./adapter-registry");
  const { ExecutionEngine } = require("./execution-engine");
  const { registerTextProviders } = require("./provider-adapters");
  const calls = [];
  const registry = new AdapterRegistry();
  const env = {
    IRHCF_ZERO_COST_MODE: "true",
    IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:11434/v1",
    IRHCF_LOCAL_LLM_MODEL: "test-local",
    IRHCF_OPENAI_COST_CLASS: "paid",
    IRHCF_OPENAI_API_KEY: "test-key"
  };
  registerTextProviders(registry, {
    local: { execute: async () => "local-only response" },
    openai: { execute: async () => { calls.push("openai"); return "paid response"; }, costClass: "paid" }
  }, { env });
  const executionEngine = new ExecutionEngine({
    adapterRegistry: registry,
    costPolicyEnv: env,
    providerTimeoutMs: 1000
  });
  const universal = createExecutionEngineUniversalAIProvider({ executionEngine, env });
  assert.deepEqual(universal.listProviders().map(item => item.name), ["local"]);
  const result = await universal.generate({
    messages: [{ role: "user", content: "Keep this free." }],
    provider: "openai",
    options: { zeroCostOnly: false }
  });
  assert.equal(result.selectedProvider, "local");
  assert.equal(result.text, "local-only response");
  assert.deepEqual(calls, [], "paid provider must never be called through the universal facade");
});
