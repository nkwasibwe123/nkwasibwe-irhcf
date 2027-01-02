"use strict";

/**
 * Central execution coordinator.
 *
 * It delegates work to registered adapters and keeps policy,
 * provider selection, fallback and verification outside agents.
 *
 * Important:
 * - It never creates provider clients.
 * - It never bypasses execution-gate.
 * - It may fail over to another registered adapter when the
 *   selected adapter fails.
 * - Verification failure is terminal for that execution result.
 */

const { validateExecutionRequest } = require("./execution-gate");
const { isProviderAllowedByBudget } = require("./cost-policy");
const { ProviderQuotaPool, isTransientFailure } = require("./provider-quota-pool");
const { decideExecutionRecovery } = require("./execution-recovery-policy");

const DEFAULT_PROVIDER_TIMEOUT_MS = 25000;
const MIN_PROVIDER_TIMEOUT_MS = 1000;
const MAX_PROVIDER_TIMEOUT_MS = 120000;

function boundedProviderTimeout(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? Math.max(MIN_PROVIDER_TIMEOUT_MS, Math.min(MAX_PROVIDER_TIMEOUT_MS, Math.trunc(parsed)))
    : DEFAULT_PROVIDER_TIMEOUT_MS;
}

function withProviderTimeout(operation, timeoutMs, adapterName) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      const error = new Error(`Provider ${adapterName} exceeded its ${timeoutMs}ms execution deadline.`);
      error.code = "PROVIDER_EXECUTION_TIMEOUT";
      error.retryable = true;
      reject(error);
    }, timeoutMs);
  });
  return Promise.race([Promise.resolve().then(() => operation(controller.signal)), timeout])
    .finally(() => clearTimeout(timer));
}

function normalizeProvider(value) {
  return String(value || "").trim().toLowerCase();
}

function toErrorRecord(error) {
  return {
    code: error?.code || "EXECUTION_FAILED",
    status: Number.isInteger(Number(error?.status)) ? Number(error.status) : null,
    retryAfterSeconds: Number.isFinite(Number(error?.retryAfterSeconds)) ? Number(error.retryAfterSeconds) : null,
    message: String(
      error?.message || "Execution adapter failed."
    ).slice(0, 1000)
  };
}

class ExecutionEngine {
  constructor({
    adapterRegistry,
    toolRegistry = null,
    providerSelector = null,
    verifier = null,
    allowFailover = true,
    providerTimeoutMs = process.env.IRHCF_PROVIDER_TIMEOUT_MS,
    costPolicyEnv = process.env,
    quotaPool = new ProviderQuotaPool()
  } = {}) {
    if (!adapterRegistry) {
      throw new Error(
        "ExecutionEngine requires an adapter registry."
      );
    }

    this.adapterRegistry = adapterRegistry;
    // Optional typed tool registry. Tool calls remain deny-by-default unless
    // a per-user permission resolver is explicitly configured there.
    this.toolRegistry = toolRegistry;
    this.providerSelector = providerSelector;
    this.verifier = verifier;
    this.costPolicyEnv = costPolicyEnv || process.env;
    this.allowFailover = allowFailover !== false;
    this.providerTimeoutMs = boundedProviderTimeout(providerTimeoutMs);
    this.quotaPool = quotaPool;
  }

  listAdapters() {
    return this.adapterRegistry.list();
  }

  getProviderQuotaStatus() {
    return this.quotaPool.getStatuses(this.adapterRegistry.list());
  }

  async selectCandidates({
    action,
    capabilities,
    input,
    metadata,
    provider
  }) {
    let candidates =
      this.adapterRegistry.findForAction(action);

    if (provider) {
      const requestedProvider =
        normalizeProvider(provider);

      candidates =
        candidates.filter(
          (item) =>
            normalizeProvider(item.provider) ===
            requestedProvider
        );
    }

    if (metadata?.zeroCostOnly === true) {
      candidates = candidates.filter(item =>
        isProviderAllowedByBudget(item.provider, this.costPolicyEnv)
      );
    }

    if (!candidates.length) {
      return [];
    }

    if (typeof this.providerSelector !== "function") {
      return candidates;
    }

    const chosen =
      await this.providerSelector({
        action,
        capabilities,
        candidates,
        input,
        metadata
      });

    if (!chosen?.name) {
      return metadata?.zeroCostOnly === true ? [] : candidates;
    }

    const selected =
      candidates.find(
        (item) => item.name === chosen.name
      );

    if (!selected) {
      return metadata?.zeroCostOnly === true ? [] : candidates;
    }

    return [
      selected,
      ...candidates.filter(
        (item) => item.name !== selected.name
      )
    ];
  }

  async executeTool({
    name,
    input,
    userId,
    taskId = null,
    consent = null,
    signal = null,
    metadata = {}
  } = {}) {
    if (!this.toolRegistry || typeof this.toolRegistry.execute !== "function") {
      const error = new Error("Typed tool registry is not configured.");
      error.code = "TOOL_REGISTRY_UNAVAILABLE";
      throw error;
    }

    // The registry independently validates the schema and resolves the
    // authenticated user's permissions. This wrapper grants no authority.
    return this.toolRegistry.execute({
      name,
      input,
      userId,
      taskId,
      consent,
      signal,
      metadata
    });
  }

  async execute({
    action,
    capabilities = [],
    authorized = false,
    userId = null,
    taskId = null,
    taskRunId = null,
    input = {},
    provider = null,
    metadata = {}
  } = {}) {
    await this.quotaPool.refresh?.();

    const initialGate =
      validateExecutionRequest({
        action,
        capabilities,
        authorized,
        // Evaluate authorization and capability policy before checking adapter
        // availability so an unavailable adapter cannot mask a denied action.
        adapterAvailable: true
      });

    if (
      initialGate.code === "UNKNOWN_ACTION" ||
      initialGate.code === "CAPABILITY_MISSING" ||
      initialGate.code === "AUTHORIZATION_REQUIRED"
    ) {
      const error = new Error(
        initialGate.reason
      );
      error.code = initialGate.code;
      error.details = initialGate;
      throw error;
    }

    const candidates =
      await this.selectCandidates({
        action,
        capabilities,
        input,
        metadata,
        provider
      });

    if (!candidates.length) {
      const error = new Error(
        "No configured execution adapter is available."
      );
      error.code = "ADAPTER_UNAVAILABLE";
      error.details = {
        ...initialGate,
        adapterAvailable: false
      };
      throw error;
    }

    const cooling = candidates.filter(item => this.quotaPool.isCoolingDown(item.provider));
    const readyCandidates = candidates.filter(item => !this.quotaPool.isCoolingDown(item.provider));
    if (!readyCandidates.length) {
      const error = new Error("All eligible providers are temporarily cooling down after rate-limit or availability failures.");
      error.code = cooling.length ? "ALL_PROVIDERS_COOLDOWN" : "ADAPTER_UNAVAILABLE";
      error.providerStatuses = this.quotaPool.getStatuses(candidates);
      error.retryAfterMs = Math.min(...error.providerStatuses.map(item => item.retryAfterMs).filter(value => value > 0));
      throw error;
    }

    const failures = [];
    const attempted = [];
    const maxAttempts = this.allowFailover ? readyCandidates.length : 1;

    for (
      let index = 0;
      index < maxAttempts;
      index++
    ) {
      const selected = readyCandidates[index];

      attempted.push(selected.name);

      try {
        const execution =
          await withProviderTimeout((signal) => this.adapterRegistry.execute({
            adapter: selected.name,
            action,
            capabilities,
            authorized,
            userId,
            taskId,
            taskRunId,
            input,
            metadata: {
              ...metadata,
              failoverAttempt: index + 1,
              failoverAvailable:
                Math.max(0, readyCandidates.length - index - 1),
              signal
            }
          }), this.providerTimeoutMs, selected.name);

        let verification = {
          verified: true,
          reason:
            "Execution completed; no custom execution verifier registered."
        };

        if (typeof this.verifier === "function") {
          verification =
            await this.verifier({
              action,
              execution,
              userId,
              taskId,
              taskRunId,
              metadata
            });
        }

        if (!verification?.verified) {
          const error = new Error(
            verification?.reason ||
              "Execution verification failed."
          );
          error.code =
            "EXECUTION_VERIFICATION_FAILED";
          error.execution = execution;
          error.verification = verification;
          throw error;
        }

        await this.quotaPool.recordSuccess(selected.provider);
        return {
          ...execution,
          verification,
          attempts: index + 1,
          attemptedAdapters: attempted
        };
      } catch (error) {
        await this.quotaPool.recordFailure(selected.provider, error);
        const recovery = decideExecutionRecovery(error, {
          language: metadata?.language || "en",
          failoverAllowed: this.allowFailover,
          attemptsRemaining: Math.max(0, maxAttempts - index - 1),
          transient: isTransientFailure(error)
        });
        failures.push({
          adapter: selected.name,
          provider: selected.provider,
          ...toErrorRecord(error),
          recovery
        });

        if (error?.code === "EXECUTION_VERIFICATION_FAILED") {
          error.recovery = recovery;
          throw error;
        }

        // Only bounded, transient failures may advance to another eligible provider.
        if (recovery.action !== "try_next_eligible_provider") break;
      }
    }

    const error = new Error(
      "All configured execution adapters failed."
    );
    error.code = "ALL_ADAPTERS_FAILED";
    error.failures = failures;
    error.attemptedAdapters = attempted;
    error.recovery = failures[failures.length - 1]?.recovery || null;
    throw error;
  }
}

module.exports = {
  DEFAULT_PROVIDER_TIMEOUT_MS,
  boundedProviderTimeout,
  withProviderTimeout,
  ExecutionEngine
};
