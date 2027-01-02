"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeCostClass,
  isProviderAllowedByBudget,
  selectProviders,
  buildProviderMatrix
} = require("./provider-router");

const localEnv = {
  IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:8080/v1",
  IRHCF_LOCAL_LLM_MODEL: "qwen-local"
};

test("zero-cost mode allows configured local provider and blocks undeclared external providers", () => {
  assert.equal(normalizeCostClass({ name: "local" }), "free_local");
  assert.equal(isProviderAllowedByBudget({ name: "local" }, localEnv), true);
  assert.equal(isProviderAllowedByBudget({ name: "openai" }, localEnv), false);
  assert.equal(isProviderAllowedByBudget({ name: "groq", costClass: "paid" }, localEnv), false);
});

test("free quota providers require explicit remaining quota and terms verification", () => {
  assert.equal(isProviderAllowedByBudget({ name: "provider", costClass: "free_quota" }, {}), false);
  assert.equal(isProviderAllowedByBudget({ name: "provider", costClass: "free_quota", freeQuotaAvailable: true }, {}), false);
  assert.equal(isProviderAllowedByBudget({ name: "provider", costClass: "free_quota", freeQuotaAvailable: true, termsVerified: true }, {}), true);
});

test("provider selection never chooses paid or unknown providers in zero-cost mode", () => {
  const result = selectProviders({
    providers: [
      { name: "openai", configured: true, available: true, costClass: "paid", priority: 1 },
      { name: "local", configured: true, available: true, priority: 100 }
    ],
    taskType: "general",
    env: localEnv
  });
  assert.equal(result.canExecute, true);
  assert.equal(result.selected.provider, "local");
  assert.deepEqual(result.candidates.map(item => item.provider), ["local"]);
});

test("provider matrix exposes cost class and budget decision", () => {
  const [local, external] = buildProviderMatrix([
    { name: "local", configured: true, available: true },
    { name: "gemini", configured: true, available: true }
  ], { env: localEnv });
  assert.equal(local.costClass, "free_local");
  assert.equal(local.allowedByBudget, true);
  assert.equal(external.costClass, "unknown");
  assert.equal(external.allowedByBudget, false);
});

test("turning off zero-cost mode alone does not enable paid providers", () => {
  assert.equal(isProviderAllowedByBudget({ name: "openai", costClass: "paid" }, { IRHCF_ZERO_COST_MODE: "false" }), false);
});

test("paid providers require all explicit budget and spend-guard gates", () => {
  const env = {
    IRHCF_ZERO_COST_MODE: "false",
    IRHCF_PAID_AI_ENABLED: "true",
    IRHCF_AI_MONTHLY_BUDGET_RWF: "2500",
    IRHCF_AI_SPEND_GUARD_READY: "true"
  };
  for (const name of ["openai", "gemini", "groq"]) {
    assert.equal(isProviderAllowedByBudget({ name, costClass: "paid" }, env), true);
  }
  assert.equal(isProviderAllowedByBudget({ name: "openai", costClass: "paid" }, { ...env, IRHCF_AI_SPEND_GUARD_READY: "false" }), false);
});

test("free quota cloud providers remain eligible when quota and terms are verified", () => {
  const env = { IRHCF_ZERO_COST_MODE: "true" };
  for (const name of ["openai", "gemini", "groq"]) {
    assert.equal(isProviderAllowedByBudget({ name, costClass: "free_quota", freeQuotaAvailable: true, termsVerified: true }, env), true);
  }
});

test("text adapters are selected for text-backed research without claiming web access", () => {
  const providers = [
    { name: "local", configured: true, available: true, priority: 1 }
  ];
  const research = selectProviders({ providers, taskType: "research", env: localEnv });
  assert.equal(research.selected.provider, "local");
  assert.deepEqual(research.requirements, ["text"]);
  assert.equal(research.selected.capabilities.webResearch, false);
});

test("model router fails closed for media capabilities not implemented by text adapters", () => {
  const providers = [
    { name: "local", configured: true, available: true },
    { name: "gemini", configured: true, available: true, costClass: "free_quota", freeQuotaAvailable: true, termsVerified: true }
  ];
  for (const taskType of ["video", "image", "audio", "multimodal"]) {
    const result = selectProviders({ providers, taskType, env: localEnv });
    assert.equal(result.canExecute, false, taskType);
    assert.equal(result.selected, null, taskType);
    assert.deepEqual(result.candidates, [], taskType);
  }
});
