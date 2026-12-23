"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { isZeroCostMode, isPrivateOrLoopbackHost, isProviderAllowedByBudget, getExternalProviderBudgetConfig } = require("./cost-policy");

test("zero-cost mode is the safe default", () => {
  assert.equal(isZeroCostMode({}), true);
  assert.equal(isZeroCostMode({ IRHCF_ZERO_COST_MODE: "false" }), false);
});

test("unknown and paid external providers are blocked in zero-cost mode", () => {
  assert.equal(isProviderAllowedByBudget("openai", {}), false);
  assert.equal(isProviderAllowedByBudget({ name: "gemini", costClass: "paid" }, {}), false);
  assert.equal(isProviderAllowedByBudget({ name: "groq" }, {}), false);
});

test("local model is allowed only on loopback or private network endpoints", () => {
  assert.equal(isProviderAllowedByBudget("local", {}), false);
  assert.equal(isProviderAllowedByBudget("local", { IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:1234/v1", IRHCF_LOCAL_LLM_MODEL: "small-model" }), true);
  assert.equal(isProviderAllowedByBudget("local", { IRHCF_LOCAL_LLM_BASE_URL: "http://192.168.1.10:1234/v1", IRHCF_LOCAL_LLM_MODEL: "small-model" }), true);
  assert.equal(isProviderAllowedByBudget("local", { IRHCF_LOCAL_LLM_BASE_URL: "https://api.vendor.example/v1", IRHCF_LOCAL_LLM_MODEL: "paid-model" }), false);
  assert.equal(isPrivateOrLoopbackHost("10.0.0.4"), true);
  assert.equal(isPrivateOrLoopbackHost("8.8.8.8"), false);
});

test("free-quota provider requires explicit quota and terms confirmation", () => {
  assert.equal(isProviderAllowedByBudget({ name: "provider", costClass: "free_quota", freeQuotaAvailable: true }, {}), false);
  assert.equal(isProviderAllowedByBudget({ name: "provider", costClass: "free_quota", freeQuotaAvailable: true, termsVerified: true }, {}), true);
});

test("explicitly disabling zero-cost mode restores configured provider eligibility", () => {
  assert.equal(isProviderAllowedByBudget("openai", { IRHCF_ZERO_COST_MODE: "false" }), true);
});

test("external provider budget flags must confirm free quota and terms", () => {
  const env = {
    IRHCF_GEMINI_FREE_QUOTA_AVAILABLE: "true",
    IRHCF_GEMINI_TERMS_VERIFIED: "true",
    IRHCF_GROQ_FREE_QUOTA_AVAILABLE: "true"
  };
  const gemini = getExternalProviderBudgetConfig("gemini", env);
  const groq = getExternalProviderBudgetConfig("groq", env);
  assert.equal(isProviderAllowedByBudget("gemini", env), true);
  assert.equal(isProviderAllowedByBudget("groq", env), false);
  assert.equal(gemini.costClass, "free_quota");
  assert.equal(groq.costClass, "unknown");
});
