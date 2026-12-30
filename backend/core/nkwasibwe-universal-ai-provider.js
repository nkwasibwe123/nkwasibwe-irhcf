"use strict";

const { isProviderAllowedByBudget, isProviderStrictlyZeroCost } = require("./cost-policy");

const PROVIDER_ID = "nkwasibwe-universal-ai";
const PROVIDER_VERSION = "0.1.0";
const MAX_MESSAGE_COUNT = 100;
const MAX_MESSAGE_CHARS = 200_000;
const MAX_RESPONSE_CHARS = 200_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;

const TASK_CAPABILITIES = Object.freeze({
  general: ["text"],
  reasoning: ["text", "reasoning"],
  coding: ["text", "reasoning", "tool_calling"],
  tools: ["text", "tool_calling"],
  vision: ["text", "vision"],
  image: ["image_generation"],
  audio: ["audio"],
  video: ["video"],
  research: ["text", "web_research"]
});

function normalize(value) {
  return String(value || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function asCapabilitySet(value) {
  if (Array.isArray(value)) return new Set(value.map(normalize).filter(Boolean));
  if (value && typeof value === "object") {
    return new Set(Object.entries(value).filter(([, enabled]) => enabled === true).map(([name]) => normalize(name)));
  }
  return new Set();
}

function validateMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_MESSAGE_COUNT) {
    throw Object.assign(new Error("Provide between 1 and 100 chat messages."), { code: "IRHCF_AI_INVALID_MESSAGES" });
  }
  let total = 0;
  const normalized = messages.map((message) => {
    const role = normalize(message?.role);
    if (!["system", "developer", "user", "assistant"].includes(role)) {
      throw Object.assign(new Error("A message contains an unsupported role."), { code: "IRHCF_AI_INVALID_ROLE" });
    }
    if (typeof message?.content !== "string") {
      throw Object.assign(new Error("Message content must be text."), { code: "IRHCF_AI_INVALID_CONTENT" });
    }
    total += message.content.length;
    return { role, content: message.content };
  });
  if (total > MAX_MESSAGE_CHARS) {
    throw Object.assign(new Error("The conversation exceeds the configured input size limit."), { code: "IRHCF_AI_INPUT_TOO_LARGE" });
  }
  return normalized;
}

function normalizeProvider(definition) {
  const name = normalize(definition?.name);
  if (!name || typeof definition?.execute !== "function") {
    throw new TypeError("Each AI provider requires a name and execute function.");
  }
  return Object.freeze({
    name,
    execute: definition.execute,
    enabled: definition.enabled !== false,
    costClass: definition.costClass || (name === "local" ? "free_local" : "unknown"),
    freeQuotaAvailable: definition.freeQuotaAvailable === true,
    termsVerified: definition.termsVerified === true,
    capabilities: asCapabilitySet(definition.capabilities),
    priority: Number.isFinite(Number(definition.priority)) ? Number(definition.priority) : 100
  });
}

function buildProviderProfiles({ providers = [], env = process.env } = {}) {
  return providers.map((item) => {
    const provider = item?.name && item?.capabilities instanceof Set ? item : normalizeProvider(item);
    return {
      name: provider.name,
      enabled: provider.enabled,
      costClass: provider.costClass,
      allowedByBudget: isProviderAllowedByBudget(provider, env),
      capabilities: [...provider.capabilities].sort(),
      priority: provider.priority
    };
  });
}

function selectCandidates({ providers = [], task = "general", capabilities = [], strategy = "balanced", env = process.env } = {}) {
  const required = new Set(TASK_CAPABILITIES[normalize(task)] || TASK_CAPABILITIES.general);
  for (const capability of capabilities) required.add(normalize(capability));
  const requestedStrategy = normalize(strategy);
  const candidates = providers.map((item) => item?.name && item?.capabilities instanceof Set ? item : normalizeProvider(item))
    .filter((provider) => provider.enabled && isProviderAllowedByBudget(provider, env))
    .filter((provider) => [...required].every((capability) => provider.capabilities.has(capability)))
    .map((provider) => {
      const health = provider.health || {};
      const successRate = Math.max(0, Math.min(1, Number(health.successRate) || 0));
      const latencyMs = Math.max(0, Number(health.latencyMs) || 0);
      let score = 100 - provider.priority + successRate * 30 - Math.min(30, latencyMs / 1000);
      if (requestedStrategy === "local_first") score += provider.name === "local" ? 1000 : 0;
      if (requestedStrategy === "fastest") score += Math.max(0, 300 - latencyMs) / 10;
      if (requestedStrategy === "reliable") score += successRate * 100;
      return { provider, score };
    })
    .sort((a, b) => b.score - a.score || a.provider.name.localeCompare(b.provider.name));
  return {
    provider: PROVIDER_ID,
    version: PROVIDER_VERSION,
    task: normalize(task) || "general",
    requiredCapabilities: [...required],
    strategy: requestedStrategy || "balanced",
    candidates: candidates.map(({ provider, score }) => ({ name: provider.name, score: Math.round(score * 100) / 100 }))
  };
}

function createNkwasibweUniversalAIProvider({ providers = [], env = process.env, timeoutMs = DEFAULT_TIMEOUT_MS, logger = console } = {}) {
  const registry = new Map();
  for (const item of providers) {
    const provider = normalizeProvider(item);
    if (registry.has(provider.name)) throw new Error("Duplicate AI provider: " + provider.name);
    registry.set(provider.name, provider);
  }
  const health = new Map();
  for (const name of registry.keys()) health.set(name, { successRate: 0, latencyMs: 0, successes: 0, failures: 0 });

  function getEligible(task, capabilities, strategy) {
    const selected = selectCandidates({
      providers: [...registry.values()].map((provider) => ({ ...provider, health: health.get(provider.name) })),
      task, capabilities, strategy, env
    });
    return selected.candidates.map((candidate) => registry.get(candidate.name));
  }

  async function generate({ messages, task = "general", capabilities = [], strategy = "balanced", provider: preferredProvider = null, options = {} } = {}) {
    const safeMessages = validateMessages(messages);
    const candidates = getEligible(task, capabilities, strategy);
    const preferred = normalize(preferredProvider);
    const ordered = preferred
      ? [...candidates].sort((a, b) => Number(b.name === preferred) - Number(a.name === preferred))
      : candidates;
    if (!ordered.length) {
      throw Object.assign(new Error("No configured provider satisfies the requested capability and zero-cost policy."), {
        code: "IRHCF_AI_NO_ELIGIBLE_PROVIDER",
        details: buildProviderProfiles({ providers: [...registry.values()], env })
      });
    }

    const timeout = Math.max(1000, Math.min(MAX_TIMEOUT_MS, Number(options.timeoutMs) || timeoutMs));
    const failures = [];
    for (const candidate of ordered) {
      const state = health.get(candidate.name);
      const controller = new AbortController();
      const startedAt = Date.now();
      let timer;
      try {
        const result = await Promise.race([
          Promise.resolve().then(() => candidate.execute({
            messages: safeMessages,
            options: { ...options, timeoutMs: timeout, signal: controller.signal }
          })),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              reject(Object.assign(new Error("Provider execution deadline exceeded."), { code: "IRHCF_AI_PROVIDER_TIMEOUT", retryable: true }));
            }, timeout);
            if (typeof timer.unref === "function") timer.unref();
          })
        ]);
        const text = typeof result === "string"
          ? result
          : result?.choices?.[0]?.message?.content ?? result?.text ?? result?.content;
        if (typeof text !== "string" || !text.trim() || text.length > MAX_RESPONSE_CHARS) {
          throw Object.assign(new Error("Provider returned an empty or oversized response."), { code: "IRHCF_AI_INVALID_PROVIDER_RESPONSE" });
        }
        state.successes += 1;
        state.successRate = state.successes / (state.successes + state.failures);
        state.latencyMs = Date.now() - startedAt;
        return {
          provider: PROVIDER_ID,
          version: PROVIDER_VERSION,
          selectedProvider: candidate.name,
          model: result?.model || null,
          text,
          failoverCount: failures.length,
          failedProviders: failures.map((item) => ({ provider: item.provider, code: item.code }))
        };
      } catch (error) {
        state.failures += 1;
        state.successRate = state.successes / (state.successes + state.failures);
        state.latencyMs = Date.now() - startedAt;
        failures.push({ provider: candidate.name, code: String(error?.code || "PROVIDER_ERROR").slice(0, 80) });
        logger.warn?.("[IRHCF_UNIVERSAL_AI] Provider attempt failed.", candidate.name, failures[failures.length - 1].code);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    throw Object.assign(new Error("All eligible AI providers failed; no answer was fabricated."), {
      code: "IRHCF_AI_ALL_PROVIDERS_FAILED",
      failures
    });
  }

  return Object.freeze({
    id: PROVIDER_ID,
    version: PROVIDER_VERSION,
    listProviders: () => buildProviderProfiles({ providers: [...registry.values()], env }),
    select: (options = {}) => selectCandidates({ providers: [...registry.values()].map((provider) => ({ ...provider, health: health.get(provider.name) })), env, ...options }),
    generate
  });
}


/**
 * Production bridge to IRHCF's existing ExecutionEngine.
 *
 * This deliberately owns no second provider registry: eligibility, quota,
 * cooldown, authorization and failover remain in the existing engine.
 * The bridge currently advertises text generation only; richer capabilities
 * must be added only when the underlying execution adapters implement them.
 */
function createExecutionEngineUniversalAIProvider({ executionEngine, env = process.env } = {}) {
  if (!executionEngine || typeof executionEngine.execute !== "function" ||
      typeof executionEngine.listAdapters !== "function") {
    throw new TypeError("A configured IRHCF ExecutionEngine is required.");
  }

  function listProviders() {
    return executionEngine.listAdapters()
      .filter((adapter) => adapter.enabled && adapter.actions?.includes("generate_text"))
      .map((adapter) => ({
        name: adapter.provider,
        adapter: adapter.name,
        enabled: true,
        costClass: adapter.metadata?.costClass || (adapter.provider === "local" ? "free_local" : "unknown"),
        allowedByBudget: isProviderStrictlyZeroCost(adapter.provider, env),
        capabilities: ["text"]
      }))
      .filter((provider) => provider.allowedByBudget);
  }

  async function generate({ messages, task = "general", capabilities = [], provider = null, options = {} } = {}) {
    const normalizedTask = normalize(task) || "general";
    const requestedCapabilities = Array.isArray(capabilities) ? capabilities.map(normalize) : [];
    if (normalizedTask !== "general" || requestedCapabilities.some((item) => item !== "text")) {
      throw Object.assign(new Error("The connected execution adapters currently support text generation only."), {
        code: "IRHCF_AI_CAPABILITY_UNAVAILABLE"
      });
    }
    const safeMessages = validateMessages(messages);
    // A requested provider is a preference, not permission to bypass policy.
    // Ignore it when it is not currently eligible so the engine can choose a safe fallback.
    const eligibleProviders = listProviders();
    const requestedProvider = normalize(provider);
    const eligiblePreference = requestedProvider && eligibleProviders.some(
      (item) => normalize(item.name) === requestedProvider
    ) ? requestedProvider : null;
    const result = await executionEngine.execute({
      action: "generate_text",
      capabilities: ["response_generation"],
      authorized: false,
      userId: options.userId || null,
      taskId: options.taskId || null,
      taskRunId: options.taskRunId || null,
      input: { messages: safeMessages, options },
      provider: eligiblePreference,
      // This facade is governed by the project's strict no-charge default.
      // Never let a caller-supplied option disable the execution engine's budget gate.
      metadata: {
        providerOptions: options,
        zeroCostOnly: true
      }
    });
    const response = result?.result;
    const text = typeof response === "string"
      ? response
      : response?.choices?.[0]?.message?.content ?? response?.text ?? response?.content;
    if (typeof text !== "string" || !text.trim() || text.length > MAX_RESPONSE_CHARS) {
      throw Object.assign(new Error("ExecutionEngine returned an empty or oversized text response."), {
        code: "IRHCF_AI_INVALID_PROVIDER_RESPONSE"
      });
    }
    return {
      provider: PROVIDER_ID,
      version: PROVIDER_VERSION,
      selectedProvider: result.provider,
      adapter: result.adapter,
      executionId: result.executionId,
      response,
      text,
      attempts: result.attempts,
      attemptedAdapters: result.attemptedAdapters || []
    };
  }

  return Object.freeze({
    id: PROVIDER_ID,
    version: PROVIDER_VERSION,
    listProviders,
    select: () => ({ provider: PROVIDER_ID, candidates: listProviders() }),
    generate
  });
}

module.exports = {
  PROVIDER_ID,
  PROVIDER_VERSION,
  TASK_CAPABILITIES,
  validateMessages,
  buildProviderProfiles,
  selectCandidates,
  createNkwasibweUniversalAIProvider,
  createExecutionEngineUniversalAIProvider
};
