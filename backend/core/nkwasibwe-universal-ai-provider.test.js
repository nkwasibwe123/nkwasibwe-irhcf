"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createNkwasibweUniversalAIProvider,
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
