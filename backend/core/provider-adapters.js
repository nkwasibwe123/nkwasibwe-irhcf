"use strict";

/**
 * Provider adapter registration for the central execution engine.
 *
 * In zero-cost mode, local execution is the default. External providers
 * must explicitly declare a verified free quota; paid and unknown-cost
 * providers are not registered.
 */

const { isProviderAllowedByBudget, normalizeCostClass } = require("./provider-router");
const { createOpenAICompatibleGenerator } = require("./openai-compatible-provider");

function freeQuotaDefinition(name, generator, env) {
  const prefix = `IRHCF_${name.toUpperCase()}_`;
  return {
    enabled: generator.configured,
    execute: ({ messages, options }) => generator.generateText(messages, options),
    costClass: String(env[prefix + "COST_CLASS"] || "unknown").trim().toLowerCase(),
    freeQuotaAvailable: String(env[prefix + "FREE_QUOTA_AVAILABLE"] || "").toLowerCase() === "true",
    termsVerified: String(env[prefix + "TERMS_VERIFIED"] || "").toLowerCase() === "true"
  };
}

function buildOptionalFreeProviders(env) {
  const providers = {};
  const openrouter = createOpenAICompatibleGenerator({
    name: "openrouter",
    baseURL: env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1",
    apiKey: env.OPENROUTER_API_KEY,
    model: env.OPENROUTER_MODEL || "openrouter/free",
    headers: {
      ...(env.OPENROUTER_SITE_URL ? { "HTTP-Referer": env.OPENROUTER_SITE_URL } : {}),
      ...(env.OPENROUTER_APP_NAME ? { "X-Title": env.OPENROUTER_APP_NAME } : {})
    }
  });
  providers.openrouter = freeQuotaDefinition("openrouter", openrouter, env);

  const sambanova = createOpenAICompatibleGenerator({
    name: "sambanova",
    baseURL: env.SAMBANOVA_BASE_URL || "https://api.sambanova.ai/v1",
    apiKey: env.SAMBANOVA_API_KEY,
    model: env.SAMBANOVA_MODEL
  });
  providers.sambanova = freeQuotaDefinition("sambanova", sambanova, env);

  const accountId = String(env.CLOUDFLARE_ACCOUNT_ID || "").trim();
  const cloudflare = createOpenAICompatibleGenerator({
    name: "cloudflare",
    baseURL: accountId && /^[a-f0-9]{32}$/i.test(accountId)
      ? `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1`
      : "",
    apiKey: env.CLOUDFLARE_API_TOKEN,
    model: env.CLOUDFLARE_MODEL
  });
  providers.cloudflare = freeQuotaDefinition("cloudflare", cloudflare, env);

  const cohere = createOpenAICompatibleGenerator({
    name: "cohere",
    baseURL: env.COHERE_BASE_URL || "https://api.cohere.ai/compatibility/v1",
    apiKey: env.COHERE_API_KEY,
    model: env.COHERE_MODEL
  });
  providers.cohere = freeQuotaDefinition("cohere", cohere, env);

  const nvidia = createOpenAICompatibleGenerator({
    name: "nvidia",
    baseURL: env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1",
    apiKey: env.NVIDIA_API_KEY,
    model: env.NVIDIA_MODEL
  });
  providers.nvidia = freeQuotaDefinition("nvidia", nvidia, env);

  return providers;
}

function normalizeProviderName(value) {
  return String(value || "").trim().toLowerCase();
}

function registerTextProviders(registry, providers = {}, options = {}) {
  if (!registry) throw new Error("Adapter registry is required.");

  const env = options.env || process.env;
  const optionalFreeProviders = buildOptionalFreeProviders(env);
  const definitions = [
    ["local", providers.local],
    ["openai", providers.openai],
    ["gemini", providers.gemini],
    ["groq", providers.groq],
    ["openrouter", providers.openrouter || optionalFreeProviders.openrouter],
    ["sambanova", providers.sambanova || optionalFreeProviders.sambanova],
    ["cloudflare", providers.cloudflare || optionalFreeProviders.cloudflare],
    ["cohere", providers.cohere || optionalFreeProviders.cohere],
    ["nvidia", providers.nvidia || optionalFreeProviders.nvidia]
  ];

  const registered = [];
  for (const [name, definition] of definitions) {
    if (!definition || typeof definition.execute !== "function") continue;

    const provider = {
      name,
      costClass: definition.costClass || (name === "local" ? "free_local" : "unknown"),
      freeQuotaAvailable: definition.freeQuotaAvailable === true,
      termsVerified: definition.termsVerified === true
    };
    if (!isProviderAllowedByBudget(provider, env)) continue;

    registry.register({
      name: `${name}-text`,
      provider: name,
      actions: ["generate_text"],
      capabilities: ["response_generation"],
      enabled: definition.enabled !== false,
      version: definition.version || "1.0.0",
      metadata: {
        type: "text_generation",
        provider: normalizeProviderName(name),
        costClass: normalizeCostClass(provider)
      },
      execute: async ({ input, metadata }) =>
        definition.execute({
          messages: Array.isArray(input?.messages) ? input.messages : [],
          options: {
            ...(input?.options || {}),
            ...(metadata?.providerOptions || {}),
            ...(metadata?.signal ? { signal: metadata.signal } : {})
          }
        })
    });
    registered.push(`${name}-text`);
  }

  return registered;
}

module.exports = {
  registerTextProviders
};
