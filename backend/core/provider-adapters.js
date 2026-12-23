"use strict";

/**
 * Provider adapter registration for the central execution engine.
 *
 * In zero-cost mode, local execution is the default. External providers
 * must explicitly declare a verified free quota; paid and unknown-cost
 * providers are not registered.
 */

const { isProviderAllowedByBudget, normalizeCostClass } = require("./provider-router");
const { getExternalProviderBudgetConfig } = require("./cost-policy");

function normalizeProviderName(value) {
  return String(value || "").trim().toLowerCase();
}

function registerTextProviders(registry, providers = {}, options = {}) {
  if (!registry) throw new Error("Adapter registry is required.");

  const env = options.env || process.env;
  const definitions = [
    ["local", providers.local],
    ["openai", providers.openai],
    ["gemini", providers.gemini],
    ["groq", providers.groq]
  ];

  const registered = [];
  for (const [name, definition] of definitions) {
    if (!definition || typeof definition.execute !== "function") continue;

    const budgetDefaults = name === "local"
      ? { costClass: "free_local", freeQuotaAvailable: false, termsVerified: false }
      : getExternalProviderBudgetConfig(name, env);
    const provider = {
      name,
      costClass: definition.costClass || budgetDefaults.costClass,
      freeQuotaAvailable: definition.freeQuotaAvailable === true || budgetDefaults.freeQuotaAvailable === true,
      termsVerified: definition.termsVerified === true || budgetDefaults.termsVerified === true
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
            ...(metadata?.providerOptions || {})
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
