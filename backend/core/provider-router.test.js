"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeCostClass,
  isProviderAllowedByBudget,
  selectProviders,
  buildProviderMatrix
} = require("./provider-router");

test("zero-cost mode allows local provider and blocks undeclared external providers", () => {
  assert.equal(normalizeCostClass({ name: "local" }), "free_local");
  assert.equal(isProviderAllowedByBudget({ name: "local" }), true);
  assert.equal(isProviderAllowedByBudget({ name: "openai" }), false);
  assert.equal(isProviderAllowedByBudget({ name: "groq", costClass: "paid" }), false);
});

test("free quota providers require explicit remaining quota and terms verification", () => {
  assert.equal(isProviderAllowedByBudget({ name: "provider", costClass: "free_quota" }), false);
  assert.equal(isProviderAllowedByBudget({ name: "provider", costClass: "free_quota", freeQuotaAvailable: true }), false);
  assert.equal(isProviderAllowedByBudget({ name: "provider", costClass: "free_quota", freeQuotaAvailable: true, termsVerified: true }), true);
});

test("provider selection never chooses paid or unknown providers in zero-cost mode", () => {
  const result = selectProviders({
    providers: [
      { name: "openai", configured: true, available: true, costClass: "paid", priority: 1 },
      { name: "local", configured: true, available: true, priority: 100 }
    ],
    taskType: "general"
  });
  assert.equal(result.canExecute, true);
  assert.equal(result.selected.provider, "local");
  assert.deepEqual(result.candidates.map(item => item.provider), ["local"]);
});

test("provider matrix exposes cost class and budget decision", () => {
  const [local, external] = buildProviderMatrix([
    { name: "local", configured: true, available: true },
    { name: "gemini", configured: true, available: true }
  ]);
  assert.equal(local.costClass, "free_local");
  assert.equal(local.allowedByBudget, true);
  assert.equal(external.costClass, "unknown");
  assert.equal(external.allowedByBudget, false);
});

test("zero-cost routing can only be disabled explicitly", () => {
  assert.equal(isProviderAllowedByBudget({ name: "openai" }, { IRHCF_ZERO_COST_MODE: "false" }), true);
});


test("self-hosted local model is preferred over eligible free cloud quotas", () => {
  const result = selectProviders({
    providers: [
      { name: "gemini", configured: true, available: true, costClass: "free_quota", freeQuotaAvailable: true, termsVerified: true, priority: 1, successRate: 1 },
      { name: "local", configured: true, available: true, priority: 100 }
    ],
    taskType: "general"
  });
  assert.equal(result.selected.provider, "local");
  assert.equal(result.fallbacks[0].provider, "gemini");
});
