"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { NATIVE_SERVICE_CATALOG, createNativeServiceRegistry } = require("./native-service-catalog");

test("native service catalogue has unique identifiers and explicit planned status", () => {
  const ids = NATIVE_SERVICE_CATALOG.map(([id]) => id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.length >= 10);
  const registry = createNativeServiceRegistry();
  const services = registry.list();
  assert.equal(services.length, ids.length);
  for (const service of services) {
    assert.equal(service.status, "planned");
    assert.equal(service.costClass, "unknown");
    assert.equal(service.nativeByDefault, true);
    assert.equal(service.metadata.catalogOnly, true);
    assert.deepEqual(service.adapters, []);
    assert.throws(() => registry.selectAdapter(service.id), {
      code: "NATIVE_SERVICE_NOT_ACCEPTED"
    });
  }
});

test("catalogue can be instantiated for controlled tests without claiming production readiness", () => {
  const registry = createNativeServiceRegistry({ status: "prototype", costClass: "local_zero_marginal" });
  assert.equal(registry.list({ status: "prototype" }).length, NATIVE_SERVICE_CATALOG.length);
  assert.equal(registry.list({ status: "production_ready" }).length, 0);
});
