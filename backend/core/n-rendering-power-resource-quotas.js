"use strict";

const DEFAULT_OWNER_RESOURCE_QUOTAS = Object.freeze({
  maxServices: 100,
  maxInstances: 100,
  maxCpuCores: 64,
  maxMemoryMiB: 262144,
  maxDiskMiB: 1048576
});

function resourceRequest(spec = {}) {
  return {
    instances: spec.numInstances ?? 1,
    cpuCores: spec.cpuLimit ?? 1,
    memoryMiB: spec.memoryMb ?? 512,
    diskMiB: spec.diskMb ?? 1024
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
