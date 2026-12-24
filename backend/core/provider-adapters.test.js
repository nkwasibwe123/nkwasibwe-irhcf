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


test("action candidates put the local model first and keep eligible cloud adapters as fallbacks", () => {
  const registry = new AdapterRegistry();
  const execute = async () => "ok";
  registerTextProviders(registry, {
    local: { execute },
    gemini: { execute, costClass: "free_quota", freeQuotaAvailable: true, termsVerified: true },
    groq: { execute, costClass: "free_quota", freeQuotaAvailable: true, termsVerified: true }
  }, { env: { IRHCF_ZERO_COST_MODE: "true" } });

  const candidates = registry.findForAction("generate_text");
  assert.deepEqual(candidates.map(item => item.provider), ["local", "gemini", "groq"]);
});
