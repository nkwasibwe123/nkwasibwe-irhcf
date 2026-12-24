"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { AdapterRegistry, PROVIDER_FAILOVER_ORDER } = require("./adapter-registry");

test("provider failover order prefers local and Groq before Gemini", () => {
  assert.deepEqual(
    PROVIDER_FAILOVER_ORDER.slice(0, 3),
    ["local", "groq", "gemini"]
  );

  const registry = new AdapterRegistry();
  for (const provider of ["gemini", "groq", "local"]) {
    registry.register({
      name: provider + "-text",
      provider,
      actions: ["generate_text"],
      execute: async () => "ok"
    });
  }

  assert.deepEqual(
    registry.findForAction("generate_text").map(adapter => adapter.provider),
    ["local", "groq", "gemini"]
  );
});
