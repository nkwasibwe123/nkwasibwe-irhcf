"use strict";

/**
 * NKWASIBWE IRHCF
 * PROVIDER ROUTER
 *
 * Agents decide WHAT work is needed.
 * Provider Router decides WHICH configured AI infrastructure
 * should perform a model-generation step.
 *
 * This module does not call providers itself. Existing provider
 * implementations remain the source of truth for API execution.
 */

const PROVIDER_CAPABILITIES = Object.freeze({
  // Registered provider adapters currently expose generate_text only.
  // Do not infer image/audio/video/research/tool capabilities from a vendor name.
  openai: { text: true, reasoning: false, toolCalling: false, multimodalInput: false, imageGeneration: false, audio: false, video: false, webResearch: false, longRunning: false },
  gemini: { text: true, reasoning: false, toolCalling: false, multimodalInput: false, imageGeneration: false, audio: false, video: false, webResearch: false, longRunning: false },
  groq: { text: true, reasoning: false, toolCalling: false, multimodalInput: false, imageGeneration: false, audio: false, video: false, webResearch: false, longRunning: false },
  local: { text: true, reasoning: false, toolCalling: false, multimodalInput: false, imageGeneration: false, audio: false, video: false, webResearch: false, longRunning: false },
  openrouter: { text: true, reasoning: false, toolCalling: false, multimodalInput: false, imageGeneration: false, audio: false, video: false, webResearch: false, longRunning: false },
  sambanova: { text: true, reasoning: false, toolCalling: false, multimodalInput: false, imageGeneration: false, audio: false, video: false, webResearch: false, longRunning: false },
  cloudflare: { text: true, reasoning: false, toolCalling: false, multimodalInput: false, imageGeneration: false, audio: false, video: false, webResearch: false, longRunning: false },
  cohere: { text: true, reasoning: false, toolCalling: false, multimodalInput: false, imageGeneration: false, audio: false, video: false, webResearch: false, longRunning: false },
  nvidia: { text: true, reasoning: false, toolCalling: false, multimodalInput: false, imageGeneration: false, audio: false, video: false, webResearch: false, longRunning: false }
});

const TASK_PROVIDER_REQUIREMENTS = Object.freeze({
  general: ["text"],
  reasoning: ["text"],
  research: ["text"],
  software: ["text"],
  multimodal: ["text", "multimodalInput"],
  image: ["imageGeneration"],
  audio: ["audio"],
  video: ["video"],
  media: ["text", "multimodalInput"],
  long_running: ["text"]
});

function normalize(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_");
}

function normalizeCostClass(provider) {
  const declared = normalize(provider?.costClass || provider?.cost_class);
  if (["free_local", "free_quota", "paid", "unknown"].includes(declared)) return declared;
  return normalize(provider?.name) === "local" ? "free_local" : "unknown";
}

const { isProviderAllowedByBudget } = require("./cost-policy");

function getProviderCapabilities(name) {
  return (
    PROVIDER_CAPABILITIES[normalize(name)] ||
    null
  );
}

function inferRequirements({
  taskType = "general",
  capabilities = [],
  mediaType = null
} = {}) {
  const requirements = new Set(
    TASK_PROVIDER_REQUIREMENTS[
      normalize(taskType)
    ] ||
    TASK_PROVIDER_REQUIREMENTS.general
  );

  const caps = new Set(
    Array.isArray(capabilities)
      ? capabilities.map(normalize)
      : []
  );

  if (
    caps.has("web_research") ||
    caps.has("source_evaluation")
  ) {
    requirements.add("webResearch");
  }

  if (
    caps.has("media_generation") ||
    caps.has("media_processing")
  ) {
    requirements.add("multimodalInput");
  }

  const normalizedMedia = normalize(mediaType);

  if (normalizedMedia === "image") {
    requirements.add("imageGeneration");
  }

  if (normalizedMedia === "audio" || normalizedMedia === "music") {
    requirements.add("audio");
  }

  if (normalizedMedia === "video") {
    requirements.add("video");
  }

  if (caps.has("task_execution")) {
    requirements.add("toolCalling");
  }

  return [...requirements];
}

function providerSupports(provider, requirements) {
  const capabilities =
    getProviderCapabilities(provider?.name);

  if (!capabilities) {
    return false;
  }

  return requirements.every(
    (requirement) =>
      capabilities[requirement] === true
  );
}

function calculateProviderScore(
  provider,
  requirements
) {
  if (!providerSupports(provider, requirements)) {
    return Number.NEGATIVE_INFINITY;
  }

  let score = 0;

  const capabilities =
    getProviderCapabilities(provider.name);

  for (const requirement of requirements) {
    if (capabilities[requirement]) {
      score += 30;
    }
  }

  score += Math.max(
    0,
    100 - Number(provider.priority || 100)
  );

  score += Math.min(
    20,
    Number(provider.successRate || 0) * 20
  );

  score -= Math.min(
    50,
    Number(provider.latencyPenalty || 0)
  );

  score -= Math.min(
    50,
    Number(provider.costPenalty || 0)
  );

  if (provider.cooldownUntil) {
    const cooldown =
      new Date(provider.cooldownUntil).getTime();

    if (
      Number.isFinite(cooldown) &&
      cooldown > Date.now()
    ) {
      return Number.NEGATIVE_INFINITY;
    }
  }

  return score;
}

function isProviderHealthy(provider, {
  now = Date.now(),
  requireFreshHealth = false,
  maxHealthAgeMs = null
} = {}) {
  if (!provider || provider.available === false) return false;
  const status = normalize(provider.healthStatus || provider.health_status || "");
  if (status && !["healthy", "available", "ok"].includes(status)) return false;
  const rawCheckedAt = provider.healthCheckedAt || provider.health_checked_at || provider.lastHealthCheckAt;
  if (requireFreshHealth && (!rawCheckedAt || !["healthy", "available", "ok"].includes(status))) return false;
  if (maxHealthAgeMs !== null && maxHealthAgeMs !== undefined) {
    const checkedAt = new Date(rawCheckedAt || "").getTime();
    const maxAge = Number(maxHealthAgeMs);
    if (!Number.isFinite(checkedAt) || !Number.isFinite(maxAge) || maxAge < 0 || now - checkedAt > maxAge) return false;
  }
  return true;
}

function satisfiesRoutingConstraints(provider, constraints = {}) {
  const requirements = constraints && typeof constraints === "object" ? constraints : {};
  const name = normalize(provider?.name);
  if (!isProviderHealthy(provider, {
    requireFreshHealth: requirements.requireFreshHealth === true,
    maxHealthAgeMs: requirements.maxHealthAgeMs
  })) return false;
  if (Array.isArray(requirements.allowedProviders) && requirements.allowedProviders.length &&
      !requirements.allowedProviders.map(normalize).includes(name)) return false;
  if (Array.isArray(requirements.excludedProviders) &&
      requirements.excludedProviders.map(normalize).includes(name)) return false;
  if (requirements.localOnly === true || requirements.noExternalProcessing === true) {
    if (name !== "local" && provider?.local !== true) return false;
  }
  if (requirements.noRetention === true && provider?.noRetention !== true) return false;
  if (requirements.dataResidency) {
    if (normalize(provider?.dataResidency || provider?.data_residency) !== normalize(requirements.dataResidency)) return false;
  }
  if (Number.isFinite(Number(requirements.maxLatencyMs))) {
    const latency = Number(provider?.latencyMs ?? provider?.latency_ms);
    if (!Number.isFinite(latency) || latency > Number(requirements.maxLatencyMs)) return false;
  }
  if (Number.isFinite(Number(requirements.minQualityScore))) {
    const quality = Number(provider?.qualityScore ?? provider?.quality_score);
    if (!Number.isFinite(quality) || quality < Number(requirements.minQualityScore)) return false;
  }
  return true;
}

function selectProviders({
  providers = [],
  taskType = "general",
  capabilities = [],
  mediaType = null,
  routingConstraints = {},
  env = process.env
} = {}) {
  const requirements = inferRequirements({
    taskType,
    capabilities,
    mediaType
  });

  const candidates = (
    Array.isArray(providers)
      ? providers
      : []
  )
    .filter(
      (provider) =>
        provider &&
        provider.configured !== false &&
        provider.available !== false &&
        isProviderAllowedByBudget(provider, env) &&
        satisfiesRoutingConstraints(provider, routingConstraints)
    )
    .map((provider) => ({
      provider: provider.name,
      model: provider.model || null,
      score: calculateProviderScore(
        provider,
        requirements
      ),
      capabilities:
        getProviderCapabilities(provider.name)
    }))
    .filter(
      (candidate) =>
        Number.isFinite(candidate.score)
    )
    .sort(
      (a, b) => b.score - a.score
    );

  return {
    requirements,
    selected:
      candidates[0] || null,
    fallbacks:
      candidates.slice(1),
    candidates,
    canExecute:
      candidates.length > 0,
    reason:
      candidates.length > 0
        ? "A compatible configured provider was selected."
        : "No configured provider currently satisfies all required capabilities."
  };
}

function buildProviderMatrix(providers = [], { env = process.env } = {}) {
  return (
    Array.isArray(providers)
      ? providers
      : []
  ).map((provider) => ({
    name: provider.name,
    model: provider.model || null,
    configured:
      Boolean(provider.configured),
    available:
      Boolean(provider.available),
    healthStatus: normalize(provider.healthStatus || provider.health_status || "unknown") || "unknown",
    healthCheckedAt: provider.healthCheckedAt || provider.health_checked_at || null,
    costClass: normalizeCostClass(provider),
    allowedByBudget: isProviderAllowedByBudget(provider, env),
    capabilities:
      getProviderCapabilities(provider.name),
    priority:
      Number(provider.priority || 100)
  }));
}

module.exports = {
  PROVIDER_CAPABILITIES,
  TASK_PROVIDER_REQUIREMENTS,
  getProviderCapabilities,
  normalizeCostClass,
  isProviderAllowedByBudget,
  inferRequirements,
  providerSupports,
  satisfiesRoutingConstraints,
  isProviderHealthy,
  calculateProviderScore,
  selectProviders,
  buildProviderMatrix
};
