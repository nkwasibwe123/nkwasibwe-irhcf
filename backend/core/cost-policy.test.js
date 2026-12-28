"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { isZeroCostMode, isPrivateOrLoopbackHost, isProviderAllowedByBudget, isPaidUsageAuthorized } = require("./cost-policy");

test("zero-cost mode is the safe default", () => {
  assert.equal(isZeroCostMode({}), true);
  assert.equal(isZeroCostMode({ IRHCF_ZERO_COST_MODE: "false" }), false);
});

test("unknown and paid external providers are blocked by default", () => {
  assert.equal(isProviderAllowedByBudget("openai", {}), false);
  assert.equal(isProviderAllowedByBudget({ name: "gemini", costClass: "paid" }, { IRHCF_ZERO_COST_MODE: "false" }), false);
  assert.equal(isProviderAllowedByBudget({ name: "groq" }, {}), false);
});

test("local model is allowed only on private endpoints or explicitly attested zero-cost HTTPS endpoints", () => {
  assert.equal(isProviderAllowedByBudget("local", {}), false);
  assert.equal(isProviderAllowedByBudget("local", { IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:1234/v1", IRHCF_LOCAL_LLM_MODEL: "small-model" }), true);
  assert.equal(isProviderAllowedByBudget("local", { IRHCF_LOCAL_LLM_BASE_URL: "http://192.168.1.10:1234/v1", IRHCF_LOCAL_LLM_MODEL: "small-model" }), true);
  assert.equal(isProviderAllowedByBudget("local", { IRHCF_LOCAL_LLM_BASE_URL: "https://api.vendor.example/v1", IRHCF_LOCAL_LLM_MODEL: "paid-model" }), false);
  assert.equal(isProviderAllowedByBudget("local", {
    IRHCF_LOCAL_LLM_BASE_URL: "https://my-tunnel.example/v1",
    IRHCF_LOCAL_LLM_MODEL: "self-hosted-model",
    IRHCF_LOCAL_LLM_ALLOW_REMOTE_HTTPS: "true",
    IRHCF_LOCAL_LLM_API_KEY: "tunnel-secret"
  }), false);
  assert.equal(isProviderAllowedByBudget("local", {
    IRHCF_LOCAL_LLM_BASE_URL: "https://my-tunnel.example/v1",
    IRHCF_LOCAL_LLM_MODEL: "self-hosted-model",
    IRHCF_LOCAL_LLM_ALLOW_REMOTE_HTTPS: "true",
    IRHCF_LOCAL_LLM_API_KEY: "tunnel-secret",
    IRHCF_LOCAL_LLM_ZERO_COST_CONFIRMED: "true"
  }), true);
  assert.equal(isProviderAllowedByBudget("local", {
    IRHCF_LOCAL_LLM_BASE_URL: "https://my-tunnel.example/v1",
    IRHCF_LOCAL_LLM_MODEL: "self-hosted-model",
    IRHCF_LOCAL_LLM_ALLOW_REMOTE_HTTPS: "true"
  }), false);
  assert.equal(isPrivateOrLoopbackHost("10.0.0.4"), true);
  assert.equal(isPrivateOrLoopbackHost("8.8.8.8"), false);
});

test("cloud free quota requires explicit available quota and verified terms", () => {
  assert.equal(isProviderAllowedByBudget({ name: "gemini", costClass: "free_quota", freeQuotaAvailable: true, termsVerified: true }, {}), true);
  assert.equal(isProviderAllowedByBudget({ name: "groq", costClass: "free_quota", freeQuotaAvailable: true, termsVerified: false }, {}), false);
  assert.equal(isProviderAllowedByBudget("gemini", {
    IRHCF_GEMINI_COST_CLASS: "free_quota",
    IRHCF_GEMINI_FREE_QUOTA_AVAILABLE: "true",
    IRHCF_GEMINI_TERMS_VERIFIED: "true"
  }), true);
});

test("disabling zero-cost mode alone never authorizes paid calls", () => {
  assert.equal(isProviderAllowedByBudget({ name: "openai", costClass: "paid" }, { IRHCF_ZERO_COST_MODE: "false" }), false);
});

test("paid calls require explicit opt-in, positive RWF cap, and verified spend guard", () => {
  const base = {
    IRHCF_ZERO_COST_MODE: "false",
    IRHCF_PAID_AI_ENABLED: "true",
    IRHCF_AI_MONTHLY_BUDGET_RWF: "5000",
    IRHCF_AI_SPEND_GUARD_READY: "true"
  };
  for (const name of ["openai", "gemini", "groq"]) {
    assert.equal(isProviderAllowedByBudget({ name, costClass: "paid" }, base), true);
    assert.equal(isProviderAllowedByBudget({ name, costClass: "paid" }, { ...base, IRHCF_AI_SPEND_GUARD_READY: "false" }), false);
  }
  assert.equal(isProviderAllowedByBudget({ name: "openai", costClass: "paid" }, { ...base, IRHCF_AI_MONTHLY_BUDGET_RWF: "0" }), false);
  assert.equal(isProviderAllowedByBudget({ name: "openai", costClass: "paid" }, { ...base, IRHCF_PAID_AI_ENABLED: "false" }), false);
  assert.equal(isProviderAllowedByBudget({ name: "openai", costClass: "paid" }, { ...base, IRHCF_ZERO_COST_MODE: "true" }), false);
});

test("shared paid usage authorization fails closed until spend guard is ready", () => {
  assert.equal(isPaidUsageAuthorized({}), false);
  const ready = {
    IRHCF_ZERO_COST_MODE: "false",
    IRHCF_PAID_AI_ENABLED: "true",
    IRHCF_AI_MONTHLY_BUDGET_RWF: "1000",
    IRHCF_AI_SPEND_GUARD_READY: "true"
  };
  assert.equal(isPaidUsageAuthorized(ready), true);
  assert.equal(isPaidUsageAuthorized({ ...ready, IRHCF_AI_SPEND_GUARD_READY: "false" }), false);
});
