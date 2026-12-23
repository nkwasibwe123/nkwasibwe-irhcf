"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { AdapterRegistry } = require("./adapter-registry");
const { registerTextProviders } = require("./provider-adapters");

test("local provider is registered while unknown and paid providers are blocked", () => {
  const registry = new AdapterRegistry();
  const execute = async () => "ok";
  const registered = registerTextProviders(registry, {
    local: { execute },
    openai: { execute, costClass: "paid" },
    gemini: { execute },
    groq: { execute, costClass: "unknown" }
  }, { env: {} });

  assert.deepEqual(registered, ["local-text"]);
  assert.equal(registry.get("local-text").provider, "local");
  assert.equal(registry.get("openai-text"), null);
  assert.equal(registry.get("gemini-text"), null);
  assert.equal(registry.get("groq-text"), null);
});

test("free-quota provider requires explicit available quota and verified terms", () => {
  const registry = new AdapterRegistry();
  const execute = async () => "ok";
  const registered = registerTextProviders(registry, {
    local: { execute },
    gemini: {
      execute,
      costClass: "free_quota",
      freeQuotaAvailable: true,
      termsVerified: true
    }
  }, { env: {} });

  assert.deepEqual(registered, ["local-text", "gemini-text"]);
});

test("explicit zero-cost mode blocks free-quota providers without quota evidence", () => {
  const registry = new AdapterRegistry();
  const execute = async () => "ok";
  const registered = registerTextProviders(registry, {
    local: { execute },
    gemini: { execute, costClass: "free_quota", freeQuotaAvailable: true }
  }, { env: { IRHCF_ZERO_COST_MODE: "true" } });

  assert.deepEqual(registered, ["local-text"]);
});

test("cloud provider adapters use explicit free-quota environment attestations", () => {
  const registry = new AdapterRegistry();
  const execute = async () => "ok";
  const env = {
    IRHCF_ZERO_COST_MODE: "true",
    IRHCF_GEMINI_FREE_QUOTA_AVAILABLE: "true",
    IRHCF_GEMINI_TERMS_VERIFIED: "true",
    IRHCF_GROQ_FREE_QUOTA_AVAILABLE: "true"
  };
  const registered = registerTextProviders(registry, {
    gemini: { execute },
    groq: { execute }
  }, { env });
  assert.deepEqual(registered, ["gemini-text"]);
  assert.equal(registry.get("gemini-text").provider, "gemini");
  assert.equal(registry.get("groq-text"), null);
});
