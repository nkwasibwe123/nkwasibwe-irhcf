"use strict";

const runtimeHealthAttestations = new WeakSet();
const consumedRuntimeHealthAttestations = new WeakSet();

function isNativeRuntimeHealthAttestation(value) {
  return Boolean(value && typeof value === "object" && runtimeHealthAttestations.has(value));
}

function consumeNativeRuntimeHealthAttestation(value) {
  if (!isNativeRuntimeHealthAttestation(value)) return false;
  runtimeHealthAttestations.delete(value);
  consumedRuntimeHealthAttestations.add(value);
  return true;
}

function isConsumedNativeRuntimeHealthAttestation(value) {
  return Boolean(value && typeof value === "object" && consumedRuntimeHealthAttestations.has(value));
}

const REQUIRED_PROVIDER_METHODS = Object.freeze(["build", "deploy", "inspect", "stop"]);
const PROVIDER_KINDS = Object.freeze(["builder", "runtime", "database", "storage", "ingress", "observability"]);

function assertPlainOwnDataRecord(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(label + ' must be a plain own-data record.');
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw new TypeError(label + ' must not use a custom prototype.');
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') throw new TypeError(label + ' must not contain symbol keys.');
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) throw new TypeError(label + ' must not contain accessor properties.');
  }
}

function snapshotPlainOwnDataRecord(value, label, allowedKeys, requiredKeys = []) {
  assertPlainOwnDataRecord(value, label);
  const keys = Reflect.ownKeys(value);
  if ((allowedKeys && keys.some(key => !allowedKeys.includes(key))) || requiredKeys.some(key => !keys.includes(key))) {
    throw new TypeError(label + ' contains unsupported or missing fields.');
  }
  const snapshot = Object.create(null);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) throw new TypeError(label + ' must not contain accessor properties.');
    snapshot[key] = descriptor.value;
  }
  return snapshot;
}

function createNativeProviderRegistry({ verifyBuilderIsolation } = {}) {
  const providers = new Map();

  function register(kind, provider) {
    if (!PROVIDER_KINDS.includes(kind)) throw new TypeError("Unknown native provider kind.");
    assertPlainOwnDataRecord(provider, "Native provider");
    if (typeof provider.id !== "string" || !/^[a-z0-9][a-z0-9._-]{1,62}$/i.test(provider.id)) {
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
    if (kind === "builder") {
      const evidence = provider.isolationEvidence;
      if (evidence && typeof evidence === 'object' && !Array.isArray(evidence)) {
        assertPlainOwnDataRecord(evidence, 'Builder isolation evidence');
        if (evidence.resourceLimits && typeof evidence.resourceLimits === 'object' && !Array.isArray(evidence.resourceLimits)) assertPlainOwnDataRecord(evidence.resourceLimits, 'Builder resource limits');
      }
      const limits = evidence?.resourceLimits;
      const evidenceKeys = ["profile", "verifiedAt", "auditReference", "hostBoundaryVerified", "networkEgressPolicy", "ephemeralWorkspace", "readOnlyRootFilesystem", "noNewPrivileges", "dropAllCapabilities", "dockerSocketMounted", "hostPathMounts", "credentialIsolation", "networkNamespaceIsolated", "processNamespaceIsolated", "mountNamespaceIsolated", "resourceLimits", "keyId", "signature"];
      const limitKeys = ["cpuMillis", "memoryMiB", "diskMiB", "pids"];
      const invalidEvidenceFields = [];
      if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) invalidEvidenceFields.push("evidence_object");
      if (!evidence || Object.keys(evidence).length !== evidenceKeys.length || Object.keys(evidence).some(key => !evidenceKeys.includes(key))) invalidEvidenceFields.push("evidence_fields");
      if (!limits || typeof limits !== "object" || Array.isArray(limits) || Object.keys(limits).length !== limitKeys.length || Object.keys(limits).some(key => !limitKeys.includes(key))) invalidEvidenceFields.push("resource_limit_fields");
      if (!["microvm", "gvisor", "kata"].includes(evidence?.profile)) invalidEvidenceFields.push("profile");
      if (typeof evidence?.verifiedAt !== "string" || Number.isNaN(Date.parse(evidence.verifiedAt))) invalidEvidenceFields.push("verifiedAt");
      if (typeof evidence?.auditReference !== "string" || !/^[a-zA-Z0-9:/._-]{8,240}$/.test(evidence.auditReference)) invalidEvidenceFields.push("auditReference");
      if (typeof evidence?.keyId !== "string" || !/^[a-zA-Z0-9._-]{3,80}$/.test(evidence.keyId)) invalidEvidenceFields.push("keyId");
      if (typeof evidence?.signature !== "string" || !/^[A-Za-z0-9_-]{80,120}$/.test(evidence.signature)) invalidEvidenceFields.push("signature");
      for (const key of ["hostBoundaryVerified", "ephemeralWorkspace", "readOnlyRootFilesystem", "noNewPrivileges", "dropAllCapabilities", "credentialIsolation", "networkNamespaceIsolated", "processNamespaceIsolated", "mountNamespaceIsolated"]) {
        if (evidence?.[key] !== true) invalidEvidenceFields.push(key);
      }
      if (evidence?.networkEgressPolicy !== "deny-by-default") invalidEvidenceFields.push("networkEgressPolicy");
      for (const key of ["dockerSocketMounted", "hostPathMounts"]) if (evidence?.[key] !== false) invalidEvidenceFields.push(key);
      if (!Number.isInteger(limits?.cpuMillis) || limits.cpuMillis < 100 || limits.cpuMillis > 64000) invalidEvidenceFields.push("cpuMillis");
      if (!Number.isInteger(limits?.memoryMiB) || limits.memoryMiB < 128 || limits.memoryMiB > 262144) invalidEvidenceFields.push("memoryMiB");
      if (!Number.isInteger(limits?.diskMiB) || limits.diskMiB < 128 || limits.diskMiB > 1048576) invalidEvidenceFields.push("diskMiB");
      if (!Number.isInteger(limits?.pids) || limits.pids < 16 || limits.pids > 8192) invalidEvidenceFields.push("pids");
      if (invalidEvidenceFields.length) throw new Error(`Builder registration blocked: isolation evidence is incomplete or invalid fields: ${invalidEvidenceFields.join(", ")}.`);
      if (typeof verifyBuilderIsolation !== "function" || verifyBuilderIsolation.configured !== true || verifyBuilderIsolation(provider, evidence) !== true) {
        throw new Error("Builder registration blocked: an independent host isolation verifier has not approved this evidence.");
      }
    }
    if (providers.has(`${kind}:${provider.id}`)) throw new Error("Provider is already registered.");
    const registeredProvider = { ...provider, kind };
    if (kind === "builder") {
      registeredProvider.isolationEvidence = Object.freeze({
        ...provider.isolationEvidence,
        resourceLimits: Object.freeze({ ...provider.isolationEvidence.resourceLimits })
      });
    }
    providers.set(`${kind}:${provider.id}`, Object.freeze(registeredProvider));
    return { registered: true, kind, id: provider.id };
  }

  function get(kind, id) {
    if (!PROVIDER_KINDS.includes(kind) || typeof id !== "string" || !/^[a-z0-9][a-z0-9._-]{1,62}$/i.test(id)) return null;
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

  async function checkReleaseHealth(providerId, target) {
    if (typeof providerId !== "string" || !/^[a-z0-9][a-z0-9._-]{1,62}$/i.test(providerId)) {
      throw Object.assign(new Error("Runtime provider identifier must be a safe primitive string."), { status: 400, code: "N_RP_INVALID_RUNTIME_PROVIDER" });
    }
    let safeTarget;
    try {
      safeTarget = snapshotPlainOwnDataRecord(target, "Runtime health-check target",
        ["releaseId", "endpoint", "healthCheckPath", "artifactDigest"],
        ["releaseId", "endpoint", "artifactDigest"]);
    } catch {
      throw Object.assign(new Error("Runtime health-check target is not a safe, supported data record."), { status: 400, code: "N_RP_INVALID_HEALTH_TARGET" });
    }
    const provider = get("runtime", providerId);
    if (!provider) throw Object.assign(new Error("Runtime health check requires a registered native runtime provider."), { status: 503, code: "N_RP_RUNTIME_PROVIDER_NOT_REGISTERED" });
    if (typeof safeTarget.releaseId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(safeTarget.releaseId) ||
        typeof safeTarget.endpoint !== "string" || safeTarget.endpoint.length > 2048 ||
        /[\u0000-\u0020\u007f-\u009f]/.test(safeTarget.endpoint) ||
        typeof safeTarget.artifactDigest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(safeTarget.artifactDigest)) {
      throw Object.assign(new Error("Runtime health check target is incomplete or outside its input bounds."), { status: 400, code: "N_RP_INVALID_HEALTH_TARGET" });
    }
    let endpoint;
    try { endpoint = new URL(safeTarget.endpoint); } catch { endpoint = null; }
    if (!endpoint || !["http:", "https:"].includes(endpoint.protocol) || !endpoint.hostname ||
        endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
      throw Object.assign(new Error("Runtime health target must be a credential-free HTTP(S) endpoint without query or fragment."), { status: 400, code: "N_RP_INVALID_HEALTH_TARGET" });
    }
    if (safeTarget.healthCheckPath != null &&
        (typeof safeTarget.healthCheckPath !== "string" || safeTarget.healthCheckPath.length > 512 ||
         !safeTarget.healthCheckPath.startsWith("/") || safeTarget.healthCheckPath.startsWith("//") ||
         /(?:^|\/)\.\.(?:\/|$)|%2e|%2f|%5c|[\u0000-\u0020\u007f-\u009f?#\\]/i.test(safeTarget.healthCheckPath))) {
      throw Object.assign(new Error("Runtime health-check path is invalid."), { status: 400, code: "N_RP_INVALID_HEALTH_TARGET" });
    }
    const result = await provider.healthCheck(Object.freeze({
      releaseId: safeTarget.releaseId,
      endpoint: safeTarget.endpoint,
      healthCheckPath: typeof safeTarget.healthCheckPath === "string" ? safeTarget.healthCheckPath : null,
      artifactDigest: safeTarget.artifactDigest
    }));
    let safeResult;
    try {
      safeResult = snapshotPlainOwnDataRecord(result, "Runtime health-check result",
        ["healthy", "statusCode", "latencyMs", "checkedAt"], ["healthy"]);
    } catch {
      throw Object.assign(new Error("Native runtime provider returned an unsafe health-check record."), { status: 502, code: "N_RP_INVALID_PROVIDER_HEALTH_RESULT" });
    }
    if (typeof safeResult.healthy !== "boolean" ||
        (safeResult.statusCode !== undefined && (!Number.isInteger(safeResult.statusCode) || safeResult.statusCode < 100 || safeResult.statusCode > 599)) ||
        (safeResult.latencyMs !== undefined && (!Number.isFinite(safeResult.latencyMs) || safeResult.latencyMs < 0 || safeResult.latencyMs > 600000)) ||
        (safeResult.checkedAt !== undefined && (typeof safeResult.checkedAt !== "string" || Number.isNaN(Date.parse(safeResult.checkedAt))))) {
      throw Object.assign(new Error("Native runtime provider returned an invalid health-check result."), { status: 502, code: "N_RP_INVALID_PROVIDER_HEALTH_RESULT" });
    }
    const attestation = Object.freeze({
      providerId,
      releaseId: safeTarget.releaseId,
      endpoint: safeTarget.endpoint,
      artifactDigest: safeTarget.artifactDigest,
      issuedAt: new Date().toISOString(),
      result: Object.freeze({
        healthy: safeResult.healthy,
        ...(safeResult.statusCode !== undefined ? { statusCode: safeResult.statusCode } : {}),
        ...(safeResult.latencyMs !== undefined ? { latencyMs: safeResult.latencyMs } : {}),
        checkedAt: safeResult.checkedAt || new Date().toISOString()
      })
    });
    runtimeHealthAttestations.add(attestation);
    return attestation;
  }

  function readiness() {
    const count = kind => [...providers.values()].filter(provider => provider.kind === kind).length;
    const readiness = {
      buildReady: count("builder") > 0,
      builderIsolationVerifierConfigured: verifyBuilderIsolation?.configured === true,
      runtimeReady: count("runtime") > 0,
      databaseReady: count("database") > 0,
      storageReady: count("storage") > 0,
      ingressReady: count("ingress") > 0,
      observabilityReady: count("observability") > 0,
      executionEnabled: false,
      reason: verifyBuilderIsolation?.configured !== true
        ? "Independent builder host isolation verifier is not configured; build execution remains blocked."
        : "Providers are interfaces only; an explicit operator-controlled execution enablement and host readiness check are still required."
    };
    readiness.providerSetReady = readiness.buildReady && readiness.runtimeReady && readiness.ingressReady;
    readiness.deployReady = readiness.providerSetReady && readiness.executionEnabled === true;
    return readiness;
  }

  return Object.freeze({ register, get, list, readiness, checkReleaseHealth });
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

module.exports = { REQUIRED_PROVIDER_METHODS, PROVIDER_KINDS, createNativeProviderRegistry, createNativeReconciler, isNativeRuntimeHealthAttestation, consumeNativeRuntimeHealthAttestation, isConsumedNativeRuntimeHealthAttestation };
