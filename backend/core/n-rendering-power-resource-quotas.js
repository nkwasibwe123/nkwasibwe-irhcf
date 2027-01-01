"use strict";

const DEFAULT_OWNER_RESOURCE_QUOTAS = Object.freeze({
  maxServices: 100,
  maxInstances: 100,
  maxCpuCores: 64,
  maxMemoryMiB: 262144,
  maxDiskMiB: 1048576
});

function resourceRequest(spec = {}) {
  const read = (value, fallback, minimum, maximum, integer = false) => {
    if (value === undefined) return fallback;
    if (typeof value !== "number" || !Number.isFinite(value) || value < minimum || value > maximum || (integer && !Number.isInteger(value))) return Number.NaN;
    return value;
  };
  return {
    instances: read(spec.numInstances, 1, 1, 100, true),
    cpuCores: read(spec.cpuLimit, 1, 0.1, 64),
    memoryMiB: read(spec.memoryMb, 512, 128, 262144, true),
    diskMiB: read(spec.diskMb, 1024, 128, 1048576, true)
  };
}

function sumUsage(specs) {
  return specs.reduce((usage, spec) => {
    const request = resourceRequest(spec);
    usage.services += 1;
    usage.instances += request.instances;
    usage.cpuCores += request.cpuCores;
    usage.memoryMiB += request.memoryMiB;
    usage.diskMiB += request.diskMiB;
    return usage;
  }, { services: 0, instances: 0, cpuCores: 0, memoryMiB: 0, diskMiB: 0 });
}

function evaluateOwnerResourceQuota({ services = [], candidate, excludeServiceId = null, quotas = DEFAULT_OWNER_RESOURCE_QUOTAS } = {}) {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new TypeError("A candidate service specification is required.");
  }
  const retained = services.filter(item => item && item.id !== excludeServiceId).map(item => item.spec || item);
  const current = sumUsage(retained);
  const projected = sumUsage([...retained, candidate]);
  const limits = { ...DEFAULT_OWNER_RESOURCE_QUOTAS, ...(quotas || {}) };
  const checks = [
    ["services", projected.services, limits.maxServices],
    ["instances", projected.instances, limits.maxInstances],
    ["cpuCores", projected.cpuCores, limits.maxCpuCores],
    ["memoryMiB", projected.memoryMiB, limits.maxMemoryMiB],
    ["diskMiB", projected.diskMiB, limits.maxDiskMiB]
  ];
  const violations = checks.filter(([, used, limit]) => !Number.isFinite(used) || !Number.isFinite(limit) || limit < 0 || used > limit)
    .map(([resource, used, limit]) => ({ resource, used, limit }));
  return Object.freeze({
    allowed: violations.length === 0,
    current: Object.freeze(current),
    projected: Object.freeze(projected),
    limits: Object.freeze(limits),
    violations: Object.freeze(violations.map(item => Object.freeze(item)))
  });
}

module.exports = { DEFAULT_OWNER_RESOURCE_QUOTAS, resourceRequest, sumUsage, evaluateOwnerResourceQuota };
