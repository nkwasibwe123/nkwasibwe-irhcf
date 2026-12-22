"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { isZeroCostMode, isPrivateOrLoopbackHost, isProviderAllowedByBudget, hasExplicitBillableUsageApproval } = require("./cost-policy");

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


test("zero-cost mode overrides any billable provider or sandbox approval flag", () => {
  const env = {
    IRHCF_ZERO_COST_MODE: "true",
    IRHCF_AUTONOMOUS_BUILD_ALLOW_BILLABLE_PROVIDER_USAGE: "true",
    IRHCF_AUTONOMOUS_BUILD_ALLOW_BILLABLE_SANDBOX_USAGE: "true"
  };
  assert.equal(hasExplicitBillableUsageApproval("IRHCF_AUTONOMOUS_BUILD_ALLOW_BILLABLE_PROVIDER_USAGE", env), false);
  assert.equal(hasExplicitBillableUsageApproval("IRHCF_AUTONOMOUS_BUILD_ALLOW_BILLABLE_SANDBOX_USAGE", env), false);
});

test("billable usage requires zero-cost mode off and an exact explicit true flag", () => {
  assert.equal(hasExplicitBillableUsageApproval("ALLOW_SPEND", { ALLOW_SPEND: "true", IRHCF_ZERO_COST_MODE: "false" }), true);
  assert.equal(hasExplicitBillableUsageApproval("ALLOW_SPEND", { ALLOW_SPEND: "yes", IRHCF_ZERO_COST_MODE: "false" }), false);
  assert.equal(hasExplicitBillableUsageApproval("ALLOW_SPEND", { ALLOW_SPEND: "true" }), false);
  assert.equal(hasExplicitBillableUsageApproval("", { IRHCF_ZERO_COST_MODE: "false" }), false);
});
