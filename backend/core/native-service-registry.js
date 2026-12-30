"use strict";

const SERVICE_STATUSES = new Set([
  "planned",
  "prototype",
  "tested",
  "production_ready",
  "externally_dependent"
]);

const COST_CLASSES = new Set([
  "local_zero_marginal",
  "approved_existing_resource",
  "metered_external",
  "unknown"
]);

function normalizeId(value, label = "service id") {
  const id = String(value || "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{1,95}$/.test(id)) {
    throw new Error(`Invalid ${label}.`);
  }
  return id;
}

function normalizeStringList(value, label) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${label} must be an array.`);
  const values = [...new Set(value.map(item => String(item || "").trim()).filter(Boolean))];
  if (values.length !== value.length) {
    throw new Error(`${label} must contain unique, non-empty strings.`);
  }
  return values;
}

function normalizeManifest(input = {}) {
  const id = normalizeId(input.id);
  const name = String(input.name || "").trim();
  const owner = String(input.owner || "").trim();
  const version = String(input.version || "").trim();
  const status = String(input.status || "").trim().toLowerCase();
  const costClass = String(input.costClass || input.cost_class || "unknown").trim().toLowerCase();

  if (!name) throw new Error("Service name is required.");
  if (!owner) throw new Error("Service owner is required.");
  if (!/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(version)) {
    throw new Error("Service version must use semantic version format.");
  }
  if (!SERVICE_STATUSES.has(status)) throw new Error("Unsupported service status.");
  if (!COST_CLASSES.has(costClass)) throw new Error("Unsupported service cost class.");

  return Object.freeze({
    id,
    name,
    owner,
    version,
    status,
    costClass,
    description: String(input.description || "").trim(),
    dataClasses: Object.freeze(normalizeStringList(input.dataClasses, "dataClasses")),
    permissions: Object.freeze(normalizeStringList(input.permissions, "permissions")),
    dependencies: Object.freeze(normalizeStringList(input.dependencies, "dependencies").map(dep => normalizeId(dep, "dependency id"))),
    nativeByDefault: input.nativeByDefault !== false,
    metadata: Object.freeze({ ...(input.metadata || {}) })
  });
}

class NativeServiceRegistry {
  constructor() {
    this.services = new Map();
    this.adapters = new Map();
  }

  register(manifest, { replace = false } = {}) {
    const normalized = normalizeManifest(manifest);
    if (this.services.has(normalized.id) && !replace) {
      throw new Error(`Service already registered: ${normalized.id}`);
    }
    this.services.set(normalized.id, normalized);
    if (replace || !this.adapters.has(normalized.id)) this.adapters.set(normalized.id, []);
    return this.describe(normalized.id);
  }

  attachAdapter(serviceId, adapter = {}) {
    const id = normalizeId(serviceId);
    if (!this.services.has(id)) throw new Error(`Unknown service: ${id}`);
    const name = String(adapter.name || "").trim().toLowerCase();
    const provider = String(adapter.provider || (adapter.native ? "native" : "external")).trim().toLowerCase();
    const kind = adapter.kind || (adapter.native ? "native" : "external");
    const costClass = String(adapter.costClass || this.services.get(id).costClass).trim().toLowerCase();
    if (!name) throw new Error("Adapter name is required.");
    if (typeof adapter.execute !== "function") throw new Error("Adapter execute function is required.");
    if (!["native", "external"].includes(kind)) throw new Error("Adapter kind must be native or external.");
    if (!COST_CLASSES.has(costClass)) throw new Error("Unsupported adapter cost class.");

    const entries = this.adapters.get(id) || [];
    if (entries.some(entry => entry.name === name)) throw new Error(`Adapter already registered: ${name}`);
    entries.push(Object.freeze({
      name,
      provider,
      kind,
      enabled: adapter.enabled !== false,
      costClass,
      execute: adapter.execute
    }));
    this.adapters.set(id, entries);
    return this.listAdapters(id);
  }

  listAdapters(serviceId) {
    const id = normalizeId(serviceId);
    return (this.adapters.get(id) || []).map(({ execute, ...adapter }) => ({ ...adapter }));
  }

  describe(serviceId) {
    const id = normalizeId(serviceId);
    const manifest = this.services.get(id);
    if (!manifest) return null;
    return {
      ...manifest,
      dataClasses: [...manifest.dataClasses],
      permissions: [...manifest.permissions],
      dependencies: [...manifest.dependencies],
      metadata: { ...manifest.metadata },
      adapters: this.listAdapters(id)
    };
  }

  list({ status, owner } = {}) {
    return [...this.services.values()]
      .filter(service => !status || service.status === status)
      .filter(service => !owner || service.owner === owner)
      .map(service => this.describe(service.id));
  }

  selectAdapter(serviceId, {
    allowExternal = false,
    ownerApproved = false,
    allowExperimental = false
  } = {}) {
    const id = normalizeId(serviceId);
    const service = this.services.get(id);
    if (!service) {
      const error = new Error(`Unknown service: ${id}`);
      error.code = "NATIVE_SERVICE_NOT_FOUND";
      throw error;
    }
    if (!allowExperimental && !["tested", "production_ready"].includes(service.status)) {
      const error = new Error("Service has not passed its implementation acceptance gate.");
      error.code = "NATIVE_SERVICE_NOT_ACCEPTED";
      throw error;
    }

    const adapters = (this.adapters.get(id) || []).filter(adapter => adapter.enabled);
    const nativeAdapter = adapters.find(adapter => adapter.kind === "native" &&
      ["local_zero_marginal", "approved_existing_resource"].includes(adapter.costClass));
    if (nativeAdapter) return this.publicAdapter(nativeAdapter);

    const meteredNative = adapters.find(adapter => adapter.kind === "native" &&
      adapter.costClass === "metered_external");
    if (meteredNative && allowExternal && ownerApproved) return this.publicAdapter(meteredNative);

    if (!allowExternal || !ownerApproved) {
      const error = new Error("External or metered adapter requires explicit owner approval.");
      error.code = "NATIVE_SERVICE_EXTERNAL_APPROVAL_REQUIRED";
      throw error;
    }

    const externalAdapter = adapters.find(adapter =>
      adapter.kind === "external" &&
      ["local_zero_marginal", "approved_existing_resource", "metered_external"].includes(adapter.costClass)
    );
    if (!externalAdapter) {
      const error = new Error("No approved-cost external adapter is available.");
      error.code = "NATIVE_SERVICE_ADAPTER_UNAVAILABLE";
      throw error;
    }
    return this.publicAdapter(externalAdapter);
  }

  publicAdapter(adapter) {
    const { execute, ...publicFields } = adapter;
    return { ...publicFields, execute };
  }
}

module.exports = {
  NativeServiceRegistry,
  SERVICE_STATUSES,
  COST_CLASSES,
  normalizeManifest
};
