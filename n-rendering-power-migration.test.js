"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { analyzeDependencies } = require("./n-rendering-power-migration");

test("orders dependencies before dependent services", () => {
  const result = analyzeDependencies([
    { sourceId: "web-1", sourceName: "Web", sourceType: "web", dependencies: [{ type: "postgresId", id: "db-1" }] },
    { sourceId: "db-1", sourceName: "Database", sourceType: "postgres", dependencies: [] }
  ]);
  assert.deepEqual(result.dependencyOrder.map(item => item.sourceId), ["db-1", "web-1"]);
  assert.equal(result.dependencyOrderComplete, true);
  assert.deepEqual(result.dependencyCycles, []);
  assert.deepEqual(result.unresolvedDependencies, []);
});

test("reports dependency cycles instead of inventing an order", () => {
  const result = analyzeDependencies([
    { sourceId: "a-1", sourceName: "A", sourceType: "web", dependencies: [{ type: "serviceId", id: "b-1" }] },
    { sourceId: "b-1", sourceName: "B", sourceType: "private", dependencies: [{ type: "serviceId", id: "a-1" }] }
  ]);
  assert.equal(result.dependencyOrder.length, 0);
  assert.deepEqual(result.dependencyCycles.map(item => item.sourceId), ["a-1", "b-1"]);
  assert.equal(result.dependencyOrderComplete, false);
});

test("reports missing and ambiguous dependency references", () => {
  const result = analyzeDependencies([
    { sourceId: "app-1", sourceName: "App", sourceType: "web", dependencies: [
      { type: "envGroupId", id: "missing-1" },
      { type: "serviceId", id: "duplicate-1" }
    ] },
    { sourceId: "duplicate-1", sourceName: "Duplicate A", sourceType: "web", dependencies: [] },
    { sourceId: "duplicate-1", sourceName: "Duplicate B", sourceType: "worker", dependencies: [] }
  ]);
  assert.equal(result.dependencyOrderComplete, false);
  assert.deepEqual(result.unresolvedDependencies.map(item => item.reason).sort(), [
    "ambiguous_source_id", "dependency_not_in_inventory"
  ]);
});

test("handles empty inventories and ignores self references", () => {
  assert.equal(analyzeDependencies([]).dependencyOrderComplete, true);
  const result = analyzeDependencies([
    { sourceId: "svc-1", sourceName: "Service", sourceType: "web", dependencies: [{ type: "serviceId", id: "svc-1" }] }
  ]);
  assert.equal(result.dependencyOrder.length, 1);
  assert.equal(result.dependencyOrderComplete, true);
});
