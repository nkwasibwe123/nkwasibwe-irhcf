"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { isZeroCostMode, isPrivateOrLoopbackHost, isProviderAllowedByBudget } = require("./cost-policy");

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
  assert.equal(isProviderAllowedByBudget("local", {
    IRHCF_LOCAL_LLM_BASE_URL: "https://my-tunnel.example/v1",
    IRHCF_LOCAL_LLM_MODEL: "self-hosted-model",
    IRHCF_LOCAL_LLM_ALLOW_REMOTE_HTTPS: "true",
    IRHCF_LOCAL_LLM_API_KEY: "tunnel-secret"
  }), true);
  assert.equal(isProviderAllowedByBudget("local", {
    IRHCF_LOCAL_LLM_BASE_URL: "https://my-tunnel.example/v1",
    IRHCF_LOCAL_LLM_MODEL: "self-hosted-model",
    IRHCF_LOCAL_LLM_ALLOW_REMOTE_HTTPS: "true"
  }), false);
  assert.equal(isProviderAllowedByBudget("local", {
    IRHCF_LOCAL_LLM_BASE_URL: "https://my-tunnel.example/v1",
    IRHCF_LOCAL_LLM_MODEL: "self-hosted-model",
    IRHCF_LOCAL_LLM_API_KEY: "tunnel-secret"
  }), false);
  assert.equal(isPrivateOrLoopbackHost("10.0.0.4"), true);
  assert.equal(isPrivateOrLoopbackHost("8.8.8.8"), false);
});

test("cloud providers require explicit free-tier class, remaining quota, and terms confirmation", () => {
  assert.equal(isProviderAllowedByBudget({ name: "gemini", costClass: "free_quota", freeQuotaAvailable: true, termsVerified: true }, {}), true);
  assert.equal(isProviderAllowedByBudget({ name: "groq", costClass: "free_quota", freeQuotaAvailable: true, termsVerified: false }, {}), false);
  assert.equal(isProviderAllowedByBudget("gemini", {
    IRHCF_GEMINI_COST_CLASS: "free_quota",
    IRHCF_GEMINI_FREE_QUOTA_AVAILABLE: "true",
    IRHCF_GEMINI_TERMS_VERIFIED: "true"
  }), true);
  assert.equal(isProviderAllowedByBudget("openai", {
    IRHCF_OPENAI_COST_CLASS: "paid",
    IRHCF_OPENAI_FREE_QUOTA_AVAILABLE: "true",
    IRHCF_OPENAI_TERMS_VERIFIED: "true"
  }), false);
});

test("explicitly disabling zero-cost mode restores configured provider eligibility", () => {
  assert.equal(isProviderAllowedByBudget("openai", { IRHCF_ZERO_COST_MODE: "false" }), true);
});
