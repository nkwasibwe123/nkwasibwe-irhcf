"use strict";

const REQUIRED_PROVIDER_METHODS = Object.freeze(["build", "deploy", "inspect", "stop"]);
const PROVIDER_KINDS = Object.freeze(["builder", "runtime", "database", "storage", "ingress", "observability"]);

function createNativeProviderRegistry() {
  const providers = new Map();

  function register(kind, provider) {
    if (!PROVIDER_KINDS.includes(kind)) throw new TypeError("Unknown native provider kind.");
    if (!provider || typeof provider.id !== "string" || !/^[a-z0-9][a-z0-9._-]{1,62}$/i.test(provider.id)) {
      throw new TypeError("Provider requires a stable safe identifier.");
    }
    const requiredMethods = {
      builder: ["build", "inspect", "stop"],
      runtime: ["deploy", "inspect", "healthCheck", "stop"],
      database: ["provision", "inspect", "backup", "restore", "stop"],
      storage: ["provision", "inspect", "mount", "snapshot", "stop"],
      ingress: ["publish", "inspect", "healthCheck", "unpublish"],
      observability: ["readLogs", "readMetrics", "configureAlerts", "inspect"]
    };
    const methods = requiredMethods[kind];
    for (const method of methods) {
      if (typeof provider[method] !== "function") throw new TypeError(`Native ${kind} provider is missing ${method}().`);
    }
    if (provider.costClass !== "zero-cost-local" && provider.costClass !== "free-tier" && provider.costClass !== "billable") {
      throw new TypeError("Provider must declare a recognized costClass.");
    }
    if (provider.isolationVerified !== true) throw new Error("Provider registration blocked: isolation has not been independently verified.");
    if (provider.costClass !== "zero-cost-local") throw new Error("Provider registration blocked: non-local providers require a separate explicit cost-approval workflow.");
    if (providers.has(`${kind}:${provider.id}`)) throw new Error("Provider is already registered.");
    providers.set(`${kind}:${provider.id}`, Object.freeze({ ...provider, kind }));
    return { registered: true, kind, id: provider.id };
  }

  function get(kind, id) {
    return providers.get(`${kind}:${id}`) || null;
  }

  function list() {
    return [...providers.values()].map(provider => ({
      id: provider.id,
      kind: provider.kind,
      costClass: provider.costClass,
      isolationVerified: provider.isolationVerified === true
    }));
  }

  function readiness() {
    const count = kind => [...providers.values()].filter(provider => provider.kind === kind).length;
    const readiness = {
      buildReady: count("builder") > 0,
      runtimeReady: count("runtime") > 0,
      databaseReady: count("database") > 0,
      storageReady: count("storage") > 0,
      ingressReady: count("ingress") > 0,
      observabilityReady: count("observability") > 0,
      executionEnabled: false,
      reason: "Providers are interfaces only; an explicit operator-controlled execution enablement and host readiness check are still required."
    };
    readiness.deployReady = readiness.buildReady && readiness.runtimeReady && readiness.ingressReady;
    return readiness;
  }

  return Object.freeze({ register, get, list, readiness });
}

function createNativeReconciler({ store, providers }) {
  if (!store || typeof store.listQueuedDeployments !== "function") {
    throw new TypeError("Native reconciler requires a durable deployment queue store.");
  }
  if (!providers || typeof providers.readiness !== "function") {
    throw new TypeError("Native reconciler requires a provider registry.");
  }
  async function reconcileOnce() {
    const readiness = providers.readiness();
    if (!readiness.deployReady || readiness.executionEnabled !== true) {
      return { processed: false, blocked: true, reason: readiness.reason || "NATIVE_EXECUTION_DISABLED", executionStarted: false };
    }
    // The queue is intentionally not claimed until a separately reviewed execution
    // controller and host-level isolation gate are available.
    return { processed: false, blocked: true, reason: "EXECUTION_CONTROLLER_NOT_IMPLEMENTED", executionStarted: false };
  }
  return Object.freeze({ reconcileOnce });
}

module.exports = { REQUIRED_PROVIDER_METHODS, PROVIDER_KINDS, createNativeProviderRegistry, createNativeReconciler };
