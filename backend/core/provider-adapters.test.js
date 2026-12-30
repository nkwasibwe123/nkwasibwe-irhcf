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
  }, { env: { IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:8080/v1", IRHCF_LOCAL_LLM_MODEL: "test-local" } });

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
  }, { env: { IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:8080/v1", IRHCF_LOCAL_LLM_MODEL: "test-local" } });

  assert.deepEqual(registered, ["local-text", "gemini-text"]);
});

test("explicit zero-cost mode blocks free-quota providers without quota evidence", () => {
  const registry = new AdapterRegistry();
  const execute = async () => "ok";
  const registered = registerTextProviders(registry, {
    local: { execute },
    gemini: { execute, costClass: "free_quota", freeQuotaAvailable: true }
  }, { env: { IRHCF_ZERO_COST_MODE: "true", IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:8080/v1", IRHCF_LOCAL_LLM_MODEL: "test-local" } });

  assert.deepEqual(registered, ["local-text"]);
});

test("eligible providers prefer local and Groq before Gemini, then other verified free providers", () => {
  const registry = new AdapterRegistry();
  const execute = async () => "ok";
  const env = { IRHCF_ZERO_COST_MODE: "true", IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:8080/v1", IRHCF_LOCAL_LLM_MODEL: "test-local" };
  for (const provider of ["openrouter", "sambanova", "cloudflare", "cohere", "nvidia"]) {
    env[`IRHCF_${provider.toUpperCase()}_COST_CLASS`] = "free_quota";
    env[`IRHCF_${provider.toUpperCase()}_FREE_QUOTA_AVAILABLE`] = "true";
    env[`IRHCF_${provider.toUpperCase()}_TERMS_VERIFIED`] = "true";
  }
  Object.assign(env, {
    OPENROUTER_API_KEY: "or-test",
    OPENROUTER_MODEL: "openrouter/free",
    SAMBANOVA_API_KEY: "sn-test",
    SAMBANOVA_MODEL: "free-model",
    CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
    CLOUDFLARE_API_TOKEN: "cf-test",
    CLOUDFLARE_MODEL: "@cf/meta/llama-3.1-8b-instruct",
    COHERE_API_KEY: "co-test",
    COHERE_MODEL: "command-r7b-12-2024",
    NVIDIA_API_KEY: "nv-test",
    NVIDIA_MODEL: "meta/llama-3.1-8b-instruct"
  });
  registerTextProviders(registry, {
    local: { execute },
    gemini: { execute, costClass: "free_quota", freeQuotaAvailable: true, termsVerified: true },
    groq: { execute, costClass: "free_quota", freeQuotaAvailable: true, termsVerified: true }
  }, { env });

  const candidates = registry.findForAction("generate_text");
  assert.deepEqual(candidates.map(item => item.provider), [
    "local", "groq", "gemini", "openrouter", "sambanova", "cloudflare", "cohere", "nvidia"
  ]);
});

test("optional free providers stay blocked when quota or terms are not explicitly verified", async () => {
  const registry = new AdapterRegistry();
  const registered = registerTextProviders(registry, {}, {
    env: {
      IRHCF_ZERO_COST_MODE: "true",
      IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:8080/v1",
      IRHCF_LOCAL_LLM_MODEL: "test-local",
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
    IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:8080/v1",
    IRHCF_LOCAL_LLM_MODEL: "test-local",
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


test("execution deadline signal reaches the registered provider options", async () => {
  const registry = new AdapterRegistry();
  const controller = new AbortController();
  let receivedSignal = null;
  registerTextProviders(registry, {
    local: {
      execute: async ({ options }) => {
        receivedSignal = options.signal;
        return "ok";
      }
    }
  }, { env: { IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:8080/v1", IRHCF_LOCAL_LLM_MODEL: "test-local" } });
  await registry.execute({
    adapter: "local-text",
    action: "generate_text",
    capabilities: ["response_generation"],
    authorized: false,
    input: { messages: [{ role: "user", content: "Hello" }] },
    metadata: { signal: controller.signal, providerOptions: {} }
  });
  assert.equal(receivedSignal, controller.signal);
});


test("server-side OpenAI, Gemini and Groq adapters work through one device-neutral registry", async () => {
  const registry = new AdapterRegistry();
  const seen = [];
  const makeProvider = name => ({
    enabled: true,
    costClass: "free_quota",
    freeQuotaAvailable: true,
    termsVerified: true,
    execute: async ({ messages, options }) => {
      seen.push({ name, messages, signal: options.signal });
      return { choices: [{ message: { role: "assistant", content: name + " response" } }] };
    }
  });
  const registered = registerTextProviders(registry, {
    openai: makeProvider("openai"),
    gemini: makeProvider("gemini"),
    groq: makeProvider("groq")
  }, { env: { IRHCF_ZERO_COST_MODE: "true" } });

  assert.deepEqual(registered, ["openai-text", "gemini-text", "groq-text"]);
  const controller = new AbortController();
  for (const name of ["openai", "gemini", "groq"]) {
    const result = await registry.execute({
      adapter: name + "-text",
      action: "generate_text",
      capabilities: ["response_generation"],
      authorized: false,
      input: { messages: [{ role: "user", content: "Device-independent test" }], options: { maxTokens: 100 } },
      metadata: { signal: controller.signal }
    });
    assert.equal(result.result.choices[0].message.content, name + " response");
  }
  assert.deepEqual(seen.map(item => item.name), ["openai", "gemini", "groq"]);
  assert.ok(seen.every(item => item.signal === controller.signal));
});
