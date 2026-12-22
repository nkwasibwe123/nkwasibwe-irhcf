"use strict";

/**
 * IRHCF ADAPTER REGISTRY
 *
 * Every adapter execution is checked against the shared cost policy before
 * its execute function is invoked. Unknown external providers fail closed.
 */

const { validateExecutionRequest, createExecutionContext } = require("./execution-gate");
const { isProviderAllowedByBudget } = require("./cost-policy");

class AdapterRegistry {
  constructor({ env = process.env } = {}) {
    this.adapters = new Map();
    this.env = env;
  }

  register({
    name,
    actions = [],
    capabilities = [],
    execute,
    provider = "internal",
    costClass = null,
    freeQuotaAvailable = false,
    termsVerified = false,
    version = "1.0.0",
    enabled = true,
    metadata = {}
  } = {}) {
    const id = String(name || "").trim().toLowerCase();

    if (!id) throw new Error("Adapter name is required.");
    if (typeof execute !== "function") throw new Error("Adapter execute function is required.");

    const providerName = String(provider || "internal").trim().toLowerCase();
    const declaredCostClass = String(
      costClass || metadata.costClass || metadata.cost_class ||
      (providerName === "internal" ? "free_local" : "unknown")
    ).trim().toLowerCase();

    this.adapters.set(id, {
      name: id,
      provider: providerName,
      costClass: declaredCostClass,
      freeQuotaAvailable: freeQuotaAvailable === true || metadata.freeQuotaAvailable === true,
      termsVerified: termsVerified === true || metadata.termsVerified === true,
      version: String(version || "1.0.0"),
      actions: [...new Set(actions.map(String))],
      capabilities: [...new Set(capabilities.map(String))],
      enabled: Boolean(enabled),
      execute,
      metadata: { ...metadata, costClass: declaredCostClass }
    });

    return this.get(id);
  }

  unregister(name) {
    return this.adapters.delete(String(name || "").trim().toLowerCase());
  }

  get(name) {
    const adapter = this.adapters.get(String(name || "").trim().toLowerCase());
    if (!adapter) return null;
    return { ...adapter, execute: undefined };
  }

  list() {
    return [...this.adapters.values()].map((adapter) => ({
      ...adapter,
      execute: undefined
    }));
  }

  findForAction(action) {
    const normalized = String(action || "").trim().toLowerCase();

    return [...this.adapters.values()]
      .filter((adapter) => adapter.enabled && adapter.actions.includes(normalized))
      .sort((a, b) => String(a.provider).localeCompare(String(b.provider)));
  }

  async execute({
    adapter,
    action,
    capabilities = [],
    authorized = false,
    userId = null,
    taskId = null,
    taskRunId = null,
    input = {},
    metadata = {}
  } = {}) {
    const selected = this.adapters.get(String(adapter || "").trim().toLowerCase());

    if (!selected || !selected.enabled) {
      const error = new Error("Execution adapter is unavailable.");
      error.code = "ADAPTER_UNAVAILABLE";
      throw error;
    }

    if (!selected.actions.includes(String(action || "").trim().toLowerCase())) {
      const error = new Error("Adapter does not support the requested action.");
      error.code = "ADAPTER_ACTION_UNSUPPORTED";
      throw error;
    }

    // This check occurs immediately before any adapter code can make a network
    // request. The internal provider is application-owned code; local and
    // free-quota providers are subject to their stricter shared policy.
    const budgetProvider = {
      name: selected.provider,
      costClass: selected.costClass,
      freeQuotaAvailable: selected.freeQuotaAvailable,
      termsVerified: selected.termsVerified
    };
    if (!isProviderAllowedByBudget(budgetProvider, this.env)) {
      const error = new Error("Adapter blocked by zero-cost provider policy.");
      error.code = "PROVIDER_BLOCKED_BY_BUDGET";
      error.details = {
        provider: selected.provider,
        costClass: selected.costClass,
        zeroCostMode: true
      };
      throw error;
    }

    const gate = validateExecutionRequest({
      action,
      capabilities,
      authorized,
      adapterAvailable: true
    });

    if (!gate.allowed) {
      const error = new Error(gate.reason);
      error.code = gate.code;
      error.details = gate;
      throw error;
    }

    const context = createExecutionContext({
      executionId: gate.executionId,
      userId,
      taskId,
      taskRunId,
      action,
      metadata: {
        ...metadata,
        adapter: selected.name,
        provider: selected.provider,
        providerCostClass: selected.costClass,
        adapterVersion: selected.version
      }
    });

    const result = await selected.execute({
      input,
      context,
      metadata: context.metadata
    });

    return {
      executionId: context.executionId,
      adapter: selected.name,
      provider: selected.provider,
      result
    };
  }
}

module.exports = {
  AdapterRegistry
};
