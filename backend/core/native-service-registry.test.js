"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { NativeServiceRegistry, normalizeManifest } = require("./native-service-registry");

function manifest(overrides = {}) {
  return {
    id: "n-search",
    name: "N-Search",
    owner: "search-domain",
    version: "1.0.0",
    status: "tested",
    costClass: "local_zero_marginal",
    dataClasses: ["public-web-content", "user-query"],
    permissions: ["search:read"],
    dependencies: [],
    ...overrides
  };
}

test("manifest validation requires ownership, version, status and known cost class", () => {
  assert.equal(normalizeManifest(manifest()).id, "n-search");
  assert.throws(() => normalizeManifest(manifest({ owner: "" })), /owner/i);
  assert.throws(() => normalizeManifest(manifest({ version: "latest" })), /semantic version/i);
  assert.throws(() => normalizeManifest(manifest({ status: "live" })), /status/i);
  assert.throws(() => normalizeManifest(manifest({ costClass: "free forever" })), /cost class/i);
});

test("registry rejects duplicate service and duplicate adapter identifiers", () => {
  const registry = new NativeServiceRegistry();
  registry.register(manifest());
  assert.throws(() => registry.register(manifest()), /already registered/i);
  registry.attachAdapter("n-search", {
    name: "builtin-search",
    kind: "native",
    execute: async () => ({ items: [] })
  });
  assert.throws(() => registry.attachAdapter("n-search", {
    name: "builtin-search",
    kind: "native",
    execute: async () => ({ items: [] })
  }), /already registered/i);
});

test("native adapter is selected by default without external approval", () => {
  const registry = new NativeServiceRegistry();
  registry.register(manifest());
  registry.attachAdapter("n-search", {
    name: "builtin-search",
    kind: "native",
    execute: async () => ({ source: "native" })
  });
  assert.equal(registry.selectAdapter("n-search").name, "builtin-search");
});

test("external adapters fail closed until both external use and owner approval are explicit", () => {
  const registry = new NativeServiceRegistry();
  registry.register(manifest({ costClass: "metered_external" }));
  registry.attachAdapter("n-search", {
    name: "vendor-search",
    kind: "external",
    provider: "vendor",
    costClass: "metered_external",
    execute: async () => ({})
  });
  assert.throws(() => registry.selectAdapter("n-search"), {
    code: "NATIVE_SERVICE_EXTERNAL_APPROVAL_REQUIRED"
  });
  assert.throws(() => registry.selectAdapter("n-search", { allowExternal: true }), {
    code: "NATIVE_SERVICE_EXTERNAL_APPROVAL_REQUIRED"
  });
  assert.equal(
    registry.selectAdapter("n-search", { allowExternal: true, ownerApproved: true }).name,
    "vendor-search"
  );
});

test("unknown-cost external adapters remain blocked even after approval", () => {
  const registry = new NativeServiceRegistry();
  registry.register(manifest());
  registry.attachAdapter("n-search", {
    name: "unknown-cost",
    kind: "external",
    costClass: "unknown",
    execute: async () => ({})
  });
  assert.throws(() => registry.selectAdapter("n-search", {
    allowExternal: true,
    ownerApproved: true
  }), { code: "NATIVE_SERVICE_ADAPTER_UNAVAILABLE" });
});

test("metered native adapters also require explicit owner approval", () => {
  const registry = new NativeServiceRegistry();
  registry.register(manifest({ costClass: "metered_external" }));
  registry.attachAdapter("n-search", {
    name: "native-hosted-search",
    kind: "native",
    costClass: "metered_external",
    execute: async () => ({})
  });
  assert.throws(() => registry.selectAdapter("n-search"), {
    code: "NATIVE_SERVICE_EXTERNAL_APPROVAL_REQUIRED"
  });
  assert.equal(
    registry.selectAdapter("n-search", { allowExternal: true, ownerApproved: true }).name,
    "native-hosted-search"
  );
});

test("planned and prototype services cannot be selected without experimental opt-in", () => {
  const registry = new NativeServiceRegistry();
  registry.register(manifest({ status: "planned" }));
  registry.attachAdapter("n-search", {
    name: "prototype",
    kind: "native",
    execute: async () => ({})
  });
  assert.throws(() => registry.selectAdapter("n-search"), {
    code: "NATIVE_SERVICE_NOT_ACCEPTED"
  });
  assert.equal(registry.selectAdapter("n-search", { allowExperimental: true }).name, "prototype");
});

test("service descriptions do not expose executable adapter functions", () => {
  const registry = new NativeServiceRegistry();
  registry.register(manifest());
  registry.attachAdapter("n-search", {
    name: "builtin-search",
    kind: "native",
    execute: async () => ({})
  });
  const description = registry.describe("n-search");
  assert.equal(description.adapters[0].name, "builtin-search");
  assert.equal(Object.hasOwn(description.adapters[0], "execute"), false);
});
