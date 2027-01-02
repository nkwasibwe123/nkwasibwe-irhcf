"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { DEFAULT_OWNER_RESOURCE_QUOTAS, resourceRequest, sumUsage, evaluateOwnerResourceQuota } = require("./n-rendering-power-resource-quotas");

test("resource requests apply bounded defaults without mutating service specs", () => {
  const spec = { name: "api", type: "web", runtime: "node" };
  assert.deepEqual(resourceRequest(spec), { instances: 1, cpuCores: 1, memoryMiB: 512, diskMiB: 1024 });
  assert.deepEqual(spec, { name: "api", type: "web", runtime: "node" });
});

test("malformed, non-finite and out-of-range resource requests fail closed", () => {
  const result = evaluateOwnerResourceQuota({
    candidate: { numInstances: "2", cpuLimit: Infinity, memoryMb: 999999, diskMb: -1 }
  });
  assert.equal(result.allowed, false);
  assert.deepEqual(result.violations.map(item => item.resource), ["instances", "cpuCores", "memoryMiB", "diskMiB"]);
});

test("usage aggregation accounts for services, replicas, CPU, memory and disk", () => {
  assert.deepEqual(sumUsage([
    { numInstances: 2, cpuLimit: 0.5, memoryMb: 256, diskMb: 512 },
    { numInstances: 1, cpuLimit: 1.5, memoryMb: 1024, diskMb: 2048 }
  ]), { services: 2, instances: 3, cpuCores: 2, memoryMiB: 1280, diskMiB: 2560 });
});

test("owner quota admits requests within hard aggregate ceilings", () => {
  const result = evaluateOwnerResourceQuota({
    services: [{ id: "one", spec: { numInstances: 4, cpuLimit: 4, memoryMb: 4096, diskMb: 8192 } }],
    candidate: { numInstances: 2, cpuLimit: 2, memoryMb: 2048, diskMb: 4096 }
  });
  assert.equal(result.allowed, true);
  assert.deepEqual(result.projected, { services: 2, instances: 6, cpuCores: 6, memoryMiB: 6144, diskMiB: 12288 });
  assert.deepEqual(result.violations, []);
});

test("owner quota blocks aggregate overages even when each service is individually valid", () => {
  const result = evaluateOwnerResourceQuota({
    services: [{ id: "one", spec: { numInstances: 90, cpuLimit: 40, memoryMb: 200000, diskMb: 900000 } }],
    candidate: { numInstances: 20, cpuLimit: 25, memoryMb: 100000, diskMb: 200000 }
  });
  assert.equal(result.allowed, false);
  assert.deepEqual(result.violations.map(item => item.resource), ["instances", "cpuCores", "memoryMiB", "diskMiB"]);
});

test("service spec updates exclude the prior version of that same service", () => {
  const result = evaluateOwnerResourceQuota({
    services: [
      { id: "replace", spec: { numInstances: 90, cpuLimit: 60, memoryMb: 200000, diskMb: 900000 } },
      { id: "keep", spec: { numInstances: 2, cpuLimit: 2, memoryMb: 2048, diskMb: 4096 } }
    ],
    excludeServiceId: "replace",
    candidate: { numInstances: 3, cpuLimit: 3, memoryMb: 3072, diskMb: 6144 }
  });
  assert.equal(result.allowed, true);
  assert.equal(result.projected.instances, 5);
  assert.equal(result.projected.services, 2);
});

test("custom lower quotas are enforced and default quotas remain immutable", () => {
  const result = evaluateOwnerResourceQuota({
    services: [{ id: "existing", spec: {} }],
    candidate: { numInstances: 2 },
    quotas: { maxServices: 1, maxInstances: 1 }
  });
  assert.equal(result.allowed, false);
  assert.deepEqual(result.violations.map(item => item.resource), ["services", "instances"]);
  assert.equal(DEFAULT_OWNER_RESOURCE_QUOTAS.maxInstances, 100);
});


test("resource quota inputs reject accessor-backed specs without invoking getters", () => {
  let getterCalls = 0;
  const candidate = { numInstances: 1, cpuLimit: 1, memoryMb: 512, diskMb: 1024 };
  Object.defineProperty(candidate, 'cpuLimit', { enumerable: true, get() { getterCalls++; return 1; } });
  assert.throws(() => evaluateOwnerResourceQuota({ candidate }), /accessor properties/);
  assert.equal(getterCalls, 0);
});

test("resource quota evaluation rejects sparse service arrays and malformed quota overrides", () => {
  const sparse = new Array(1);
  assert.throws(() => evaluateOwnerResourceQuota({ services: sparse, candidate: {} }), /sparse entries/);
  assert.throws(() => evaluateOwnerResourceQuota({ candidate: {}, quotas: { maxInstances: 1.5 } }), /non-negative safe integer/);
  assert.throws(() => evaluateOwnerResourceQuota({ candidate: {}, quotas: { maxInstances: 1, unexpected: 2 } }), /non-negative safe integer/);
});

test("owner service records and nested specs reject accessors and custom prototypes", () => {
  let getterCalls = 0;
  const service = { id: 'existing', spec: {} };
  Object.defineProperty(service, 'spec', { enumerable: true, get() { getterCalls++; return {}; } });
  assert.throws(() => evaluateOwnerResourceQuota({ services: [service], candidate: {} }), /accessor properties/);
  assert.equal(getterCalls, 0);
  const custom = Object.assign(Object.create({ inherited: true }), { numInstances: 1 });
  assert.throws(() => resourceRequest(custom), /custom prototype/);
});
