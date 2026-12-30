"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { CAPABILITIES, validateRegistry, listCapabilities, getCapability } = require("./capability-registry");

test("built-in capability registry is valid and dependency references resolve", () => {
  assert.equal(validateRegistry(), true);
  assert.ok(CAPABILITIES.length >= 10);
});

test("registry identifies native core separately from optional external adapters", () => {
  assert.equal(getCapability("native-keyring").ownership, "native");
  assert.equal(getCapability("n-rendering-power").ownership, "adapter");
  assert.equal(getCapability("n-rendering-power").status, "optional-adapter");
});

test("registry filters by ownership, status and cost class", () => {
  assert.deepEqual(listCapabilities({ ownership: "native" }).map(x => x.id), ["native-keyring"]);
  assert.ok(listCapabilities({ costClass: "zero-cost-core" }).length > 0);
  assert.ok(listCapabilities({ status: "not-implemented" }).every(x => x.status === "not-implemented"));
});

test("registry returns defensive copies and does not expose mutable internals", () => {
  const item = getCapability("native-keyring");
  item.dependencies.push("tampered");
  assert.deepEqual(getCapability("native-keyring").dependencies, []);
});

test("registry rejects duplicate IDs and unknown dependencies", () => {
  const valid = { id: "alpha", name: "Alpha", ownership: "native", status: "foundation", dependencies: [], costClass: "zero-cost-core" };
  assert.throws(() => validateRegistry([valid, { ...valid }]), /Duplicate capability id/);
  assert.throws(() => validateRegistry([{ ...valid, dependencies: ["missing"] }]), /Unknown dependency/);
});
