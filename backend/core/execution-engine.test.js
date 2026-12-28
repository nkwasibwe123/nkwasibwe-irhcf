"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { ExecutionEngine, boundedProviderTimeout } = require("./execution-engine");

function registry(adapters, execute) {
  return {
    findForAction() { return adapters; },
    async execute(request) { return execute(request); },
    list() { return adapters; }
  };
}

const request = {
  action: "generate_text",
  capabilities: ["response_generation"],
  input: { messages: [{ role: "user", content: "Hello" }] }
};

test("provider execution deadline is bounded and configurable", () => {
  assert.equal(boundedProviderTimeout(undefined), 25000);
  assert.equal(boundedProviderTimeout(500), 1000);
  assert.equal(boundedProviderTimeout(5000), 5000);
  assert.equal(boundedProviderTimeout(999999), 120000);
});

test("slow provider times out and engine fails over to the next eligible adapter", async () => {
  const adapters = [
    { name: "gemini-text", provider: "gemini" },
    { name: "groq-text", provider: "groq" }
  ];
  let aborted = false;
  const engine = new ExecutionEngine({
    adapterRegistry: registry(adapters, async ({ adapter, metadata }) => {
      if (adapter === "gemini-text") {
        metadata.signal.addEventListener("abort", () => { aborted = true; }, { once: true });
        return new Promise(() => {});
      }
      return { provider: "groq", result: { choices: [{ message: { content: "A complete answer." } }] } };
    }),
    providerTimeoutMs: 1000
  });
  const result = await engine.execute(request);
  assert.equal(result.provider, "groq");
  assert.equal(result.attempts, 2);
  assert.equal(result.attemptedAdapters[0], "gemini-text");
  assert.equal(aborted, true, "timed-out upstream provider must receive an abort signal");
});

test("provider timeout is reported as a retryable adapter failure when all providers stall", async () => {
  const adapters = [{ name: "gemini-text", provider: "gemini" }];
  const engine = new ExecutionEngine({
    adapterRegistry: registry(adapters, () => new Promise(() => {})),
    providerTimeoutMs: 1000
  });
  await assert.rejects(engine.execute(request), error => {
    assert.equal(error.code, "ALL_ADAPTERS_FAILED");
    assert.equal(error.failures[0].code, "PROVIDER_EXECUTION_TIMEOUT");
    return true;
  });
});

test("provider failures do not bypass the execution authorization gate", async () => {
  const engine = new ExecutionEngine({
    adapterRegistry: registry([{ name: "account-text", provider: "local" }], async () => ({ result: "ok" })),
    providerTimeoutMs: 1000
  });
  await assert.rejects(engine.execute({
    action: "account_action",
    capabilities: ["account_control", "task_execution"],
    authorized: false
  }), error => error.code === "AUTHORIZATION_REQUIRED");
});

test("zero-cost execution uses only the local adapter and never fails over to cloud providers", async () => {
  const adapters = [
    { name: "local-text", provider: "local" },
    { name: "groq-text", provider: "groq" },
    { name: "gemini-text", provider: "gemini" }
  ];
  const attempted = [];
  const engine = new ExecutionEngine({
    adapterRegistry: registry(adapters, async ({ adapter }) => {
      attempted.push(adapter);
      if (adapter === "local-text") throw new Error("local model unavailable");
      return { provider: "cloud", result: { choices: [{ message: { content: "must not run" } }] } };
    })
  });
  await assert.rejects(engine.execute({
    ...request,
    metadata: { zeroCostOnly: true, researchAutoBuild: { enabled: true } }
  }), error => error.code === "ALL_ADAPTERS_FAILED");
  assert.deepEqual(attempted, ["local-text"]);
});

test("zero-cost execution fails closed when no local adapter exists", async () => {
  const adapters = [{ name: "groq-text", provider: "groq" }];
  let calls = 0;
  const engine = new ExecutionEngine({
    adapterRegistry: registry(adapters, async () => { calls += 1; return { result: "no" }; })
  });
  await assert.rejects(engine.execute({
    ...request,
    metadata: { zeroCostOnly: true }
  }), error => error.code === "ADAPTER_UNAVAILABLE");
  assert.equal(calls, 0);
});
