"use strict";

/**
 * Central inventory of IRHCF capabilities.
 *
 * "native" means the capability is implemented by IRHCF-owned code.
 * "adapter" means the current implementation depends on an optional external
 * provider. "planned" means no production-ready implementation is asserted.
 * Readiness is deliberately conservative and must be updated only with tests.
 */

const CAPABILITIES = Object.freeze([
  { id: "identity", name: "Identity and authentication", ownership: "mixed", status: "foundation", dependencies: ["native-keyring"], costClass: "zero-cost-core" },
  { id: "native-keyring", name: "Native cryptographic key derivation", ownership: "native", status: "implemented-foundation", dependencies: [], costClass: "zero-cost-core" },
  { id: "database", name: "Database and durable records", ownership: "adapter", status: "provider-dependent", dependencies: [], costClass: "infrastructure" },
  { id: "object-storage", name: "Object and file storage", ownership: "planned", status: "not-implemented", dependencies: [], costClass: "infrastructure" },
  { id: "compute", name: "Compute and workload execution", ownership: "planned", status: "not-implemented", dependencies: [], costClass: "infrastructure" },
  { id: "ai-runtime", name: "Native AI runtime and model serving", ownership: "planned", status: "not-implemented", dependencies: ["compute"], costClass: "heavy-compute" },
  { id: "agents", name: "Agent orchestration", ownership: "mixed", status: "foundation", dependencies: ["ai-runtime"], costClass: "zero-cost-core" },
  { id: "search", name: "Search and knowledge index", ownership: "mixed", status: "foundation", dependencies: ["database"], costClass: "zero-cost-core" },
  { id: "codeforge", name: "Native Git and developer platform", ownership: "planned", status: "not-implemented", dependencies: ["object-storage", "compute"], costClass: "infrastructure" },
  { id: "network", name: "N-Internet networking and routing", ownership: "planned", status: "not-implemented", dependencies: ["compute"], costClass: "infrastructure" },
  { id: "communication", name: "Messaging and social communication", ownership: "planned", status: "not-implemented", dependencies: ["identity", "database"], costClass: "zero-cost-core" },
  { id: "office", name: "Productivity and office suite", ownership: "planned", status: "not-implemented", dependencies: ["object-storage"], costClass: "zero-cost-core" },
  { id: "media", name: "Media creation and processing", ownership: "adapter", status: "provider-dependent", dependencies: ["compute", "object-storage"], costClass: "heavy-compute" },
  { id: "commerce", name: "Commerce and payment rails", ownership: "adapter", status: "provider-dependent", dependencies: ["identity"], costClass: "transactional" },
  { id: "n-rendering-power", name: "N Rendering Power provider management", ownership: "adapter", status: "optional-adapter", dependencies: [], costClass: "provider-billed" }
]);

const VALID_OWNERSHIP = new Set(["native", "adapter", "planned", "mixed"]);
const VALID_STATUS = new Set(["implemented-foundation", "foundation", "provider-dependent", "optional-adapter", "not-implemented"]);
const VALID_COST = new Set(["zero-cost-core", "infrastructure", "heavy-compute", "transactional", "provider-billed"]);

function validateRegistry(entries = CAPABILITIES) {
  if (!Array.isArray(entries)) throw new TypeError("Capability registry must be an array.");
  const ids = new Set();
  for (const item of entries) {
    if (!item || typeof item.id !== "string" || !/^[a-z0-9-]+$/.test(item.id)) throw new TypeError("Invalid capability id.");
    if (ids.has(item.id)) throw new Error(`Duplicate capability id: ${item.id}`);
    ids.add(item.id);
    if (!item.name || !VALID_OWNERSHIP.has(item.ownership) || !VALID_STATUS.has(item.status) || !VALID_COST.has(item.costClass)) {
      throw new Error(`Invalid capability metadata: ${item.id}`);
    }
    if (!Array.isArray(item.dependencies)) throw new TypeError(`Dependencies must be an array: ${item.id}`);
  }
  for (const item of entries) {
    for (const dependency of item.dependencies) {
      if (!ids.has(dependency)) throw new Error(`Unknown dependency ${dependency} for ${item.id}`);
      if (dependency === item.id) throw new Error(`Self dependency: ${item.id}`);
    }
  }
  return true;
}

function listCapabilities({ ownership, status, costClass } = {}) {
  return CAPABILITIES.filter(item =>
    (!ownership || item.ownership === ownership) &&
    (!status || item.status === status) &&
    (!costClass || item.costClass === costClass)
  ).map(item => ({ ...item, dependencies: [...item.dependencies] }));
}

function getCapability(id) {
  const item = CAPABILITIES.find(entry => entry.id === id);
  return item ? { ...item, dependencies: [...item.dependencies] } : null;
}

validateRegistry();

module.exports = { CAPABILITIES, validateRegistry, listCapabilities, getCapability };
