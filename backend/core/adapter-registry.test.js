"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { AdapterRegistry } = require("./adapter-registry");

const request = {
  action: "generate_text",
  capabilities: ["response_generation"],
  input: { messages: [{ role: "user", content: "test" }] }
};

test("internal application-owned adapter executes in zero-cost mode", async () => {
  const registry = new AdapterRegistry({ env: {} });
  let calls = 0;
  registry.register({
    name: "internal-text",
    actions: ["generate_text"],
    capabilities: ["response_generation"],
    execute: async () => { calls += 1; return "ok"; }
  });

  const result = await registry.execute({ adapter: "internal-text", ...request });
  assert.equal(result.result, "ok");
  assert.equal(calls, 1);
});

test("unknown and paid external adapters are blocked before execute is called", async () => {
  for (const costClass of ["unknown", "paid"]) {
    const registry = new AdapterRegistry({ env: {} });
    let calls = 0;
    registry.register({
      name: "external-text",
      provider: "third-party",
      costClass,
      actions: ["generate_text"],
      capabilities: ["response_generation"],
      execute: async () => { calls += 1; return "should not run"; }
    });

    await assert.rejects(
      registry.execute({ adapter: "external-text", ...request }),
      (error) => error.code === "PROVIDER_BLOCKED_BY_BUDGET"
    );
    assert.equal(calls, 0);
  }
});

test("free-quota adapter requires both live quota evidence and verified terms", async () => {
  const registry = new AdapterRegistry({ env: {} });
  let calls = 0;
  registry.register({
    name: "quota-text",
    provider: "third-party",
    costClass: "free_quota",
    freeQuotaAvailable: true,
    termsVerified: false,
    actions: ["generate_text"],
    capabilities: ["response_generation"],
    execute: async () => { calls += 1; return "ok"; }
  });

  await assert.rejects(
    registry.execute({ adapter: "quota-text", ...request }),
    (error) => error.code === "PROVIDER_BLOCKED_BY_BUDGET"
  );
  assert.equal(calls, 0);

  const allowed = new AdapterRegistry({ env: {} });
  allowed.register({
    name: "verified-quota-text",
    provider: "third-party",
    costClass: "free_quota",
    freeQuotaAvailable: true,
    termsVerified: true,
    actions: ["generate_text"],
    capabilities: ["response_generation"],
    execute: async () => { calls += 1; return "free"; }
  });
  const result = await allowed.execute({ adapter: "verified-quota-text", ...request });
  assert.equal(result.result, "free");
  assert.equal(calls, 1);
});

test("local adapter requires a configured private endpoint in zero-cost mode", async () => {
  let calls = 0;
  const registry = new AdapterRegistry({ env: {} });
  registry.register({
    name: "local-text",
    provider: "local",
    costClass: "free_local",
    actions: ["generate_text"],
    capabilities: ["response_generation"],
    execute: async () => { calls += 1; return "local"; }
  });

  await assert.rejects(
    registry.execute({ adapter: "local-text", ...request }),
    (error) => error.code === "PROVIDER_BLOCKED_BY_BUDGET"
  );
  assert.equal(calls, 0);
});

test("local adapter executes only with a private local endpoint configured", async () => {
  let calls = 0;
  const registry = new AdapterRegistry({
    env: {
      IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:11434",
      IRHCF_LOCAL_LLM_MODEL: "test-model"
    }
  });
  registry.register({
    name: "local-text",
    provider: "local",
    costClass: "free_local",
    actions: ["generate_text"],
    capabilities: ["response_generation"],
    execute: async () => { calls += 1; return "local"; }
  });

  const result = await registry.execute({ adapter: "local-text", ...request });
  assert.equal(result.result, "local");
  assert.equal(calls, 1);
});
