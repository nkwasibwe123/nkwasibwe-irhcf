"use strict";

const DEFAULT_OWNER_RESOURCE_QUOTAS = Object.freeze({
  maxServices: 100,
  maxInstances: 100,
  maxCpuCores: 64,
  maxMemoryMiB: 262144,
  maxDiskMiB: 1048576
});

function assertPlainOwnDataRecord(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(label + ' must be a plain data record.');
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw new TypeError(label + ' must not use a custom prototype.');
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') throw new TypeError(label + ' must not contain symbol keys.');
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) throw new TypeError(label + ' must not contain accessor properties.');
  }
}

function assertDenseArray(value, label) {
  if (!Array.isArray(value)) throw new TypeError(label + ' must be an array.');
  for (let index = 0; index < value.length; index++) if (!Object.prototype.hasOwnProperty.call(value, index)) throw new TypeError(label + ' must not contain sparse entries.');
}

function resourceRequest(spec = {}) {
  assertPlainOwnDataRecord(spec, 'Resource specification');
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
  assertDenseArray(specs, 'Service specifications');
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

function evaluateOwnerResourceQuota(input = {}) {
  assertPlainOwnDataRecord(input, 'Quota evaluation input');
  const services = input.services === undefined ? [] : input.services;
  const candidate = input.candidate;
  const excludeServiceId = input.excludeServiceId === undefined ? null : input.excludeServiceId;
  const quotas = input.quotas === undefined ? DEFAULT_OWNER_RESOURCE_QUOTAS : input.quotas;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) throw new TypeError('A candidate service specification is required.');
  assertDenseArray(services, 'Owner services');
  assertPlainOwnDataRecord(quotas, 'Resource quotas');
  const allowedQuotaKeys = new Set(Object.keys(DEFAULT_OWNER_RESOURCE_QUOTAS));
  for (const key of Object.keys(quotas)) {
    if (!allowedQuotaKeys.has(key) || typeof quotas[key] !== 'number' || !Number.isSafeInteger(quotas[key]) || quotas[key] < 0) throw new TypeError('Resource quota overrides must use supported non-negative safe integer limits.');
  }
  const retained = services.map(item => {
    assertPlainOwnDataRecord(item, 'Owner service');
    if (item.spec === undefined) return item;
    assertPlainOwnDataRecord(item.spec, 'Owner service specification');
    return item.spec;
  }).filter((spec, index) => services[index].id !== excludeServiceId);
  const current = sumUsage(retained);
  const projected = sumUsage([...retained, candidate]);
  const limits = { ...DEFAULT_OWNER_RESOURCE_QUOTAS, ...quotas };
  const checks = [
    ['services', projected.services, limits.maxServices],
    ['instances', projected.instances, limits.maxInstances],
    ['cpuCores', projected.cpuCores, limits.maxCpuCores],
    ['memoryMiB', projected.memoryMiB, limits.maxMemoryMiB],
    ['diskMiB', projected.diskMiB, limits.maxDiskMiB]
  ];
  const violations = checks.filter(([, used, limit]) => !Number.isFinite(used) || !Number.isFinite(limit) || limit < 0 || used > limit).map(([resource, used, limit]) => ({ resource, used, limit }));
  return Object.freeze({ allowed: violations.length === 0, current: Object.freeze(current), projected: Object.freeze(projected), limits: Object.freeze(limits), violations: Object.freeze(violations.map(item => Object.freeze(item))) });
}

module.exports = { DEFAULT_OWNER_RESOURCE_QUOTAS, resourceRequest, sumUsage, evaluateOwnerResourceQuota };
