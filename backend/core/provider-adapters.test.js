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


test("verified zero-cost OpenRouter, SambaNova and Cloudflare adapters are registered", () => {
  const registry = new AdapterRegistry();
  const env = {
    IRHCF_ZERO_COST_MODE: "true",
    OPENROUTER_API_KEY: "or-test",
    OPENROUTER_MODEL: "openrouter/free",
    IRHCF_OPENROUTER_COST_CLASS: "free_quota",
    IRHCF_OPENROUTER_FREE_QUOTA_AVAILABLE: "true",
    IRHCF_OPENROUTER_TERMS_VERIFIED: "true",
    SAMBANOVA_API_KEY: "sn-test",
    SAMBANOVA_MODEL: "gpt-oss-120b",
    IRHCF_SAMBANOVA_COST_CLASS: "free_quota",
    IRHCF_SAMBANOVA_FREE_QUOTA_AVAILABLE: "true",
    IRHCF_SAMBANOVA_TERMS_VERIFIED: "true",
    CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
    CLOUDFLARE_API_TOKEN: "cf-test",
    CLOUDFLARE_MODEL: "@cf/meta/llama-3.1-8b-instruct",
    IRHCF_CLOUDFLARE_COST_CLASS: "free_quota",
    IRHCF_CLOUDFLARE_FREE_QUOTA_AVAILABLE: "true",
    IRHCF_CLOUDFLARE_TERMS_VERIFIED: "true"
  };
  const registered = registerTextProviders(registry, {
    local: { execute: async () => "local" }
  }, { env });

  assert.deepEqual(registered, [
    "local-text",
    "openrouter-text",
    "sambanova-text",
    "cloudflare-text"
  ]);
  assert.equal(registry.get("openrouter-text").provider, "openrouter");
  assert.equal(registry.get("sambanova-text").provider, "sambanova");
  assert.equal(registry.get("cloudflare-text").provider, "cloudflare");
});

test("optional free providers stay blocked when quota or terms are not explicitly verified", async () => {
  const registry = new AdapterRegistry();
  const registered = registerTextProviders(registry, {}, {
    env: {
      IRHCF_ZERO_COST_MODE: "true",
      OPENROUTER_API_KEY: "or-test",
      OPENROUTER_MODEL: "openrouter/free",
      IRHCF_OPENROUTER_COST_CLASS: "free_quota",
      IRHCF_OPENROUTER_FREE_QUOTA_AVAILABLE: "true",
      IRHCF_OPENROUTER_TERMS_VERIFIED: "false"
    }
  });
  assert.deepEqual(registered, []);
  assert.equal(registry.get("openrouter-text"), null);
});


test("verified Cohere trial and NVIDIA prototype adapters are registered only with explicit zero-cost eligibility", () => {
  const registry = new AdapterRegistry();
  const env = {
    IRHCF_ZERO_COST_MODE: "true",
    COHERE_API_KEY: "cohere-test",
    COHERE_MODEL: "command-r7b-12-2024",
    IRHCF_COHERE_COST_CLASS: "free_quota",
    IRHCF_COHERE_FREE_QUOTA_AVAILABLE: "true",
    IRHCF_COHERE_TERMS_VERIFIED: "true",
    NVIDIA_API_KEY: "nvidia-test",
    NVIDIA_MODEL: "meta/llama-3.1-8b-instruct",
    IRHCF_NVIDIA_COST_CLASS: "free_quota",
    IRHCF_NVIDIA_FREE_QUOTA_AVAILABLE: "true",
    IRHCF_NVIDIA_TERMS_VERIFIED: "true"
  };
  const registered = registerTextProviders(registry, {
    local: { execute: async () => "local" }
  }, { env });
  assert.deepEqual(registered, ["local-text", "cohere-text", "nvidia-text"]);
  assert.equal(registry.get("cohere-text").provider, "cohere");
  assert.equal(registry.get("nvidia-text").provider, "nvidia");
});
