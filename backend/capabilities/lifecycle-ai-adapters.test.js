"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { validateCandidateFiles, parseJson, createCapabilityLifecycleAdapters } = require("./lifecycle-ai-adapters");

test("candidate files are bounded and reject unsafe paths", () => {
  assert.throws(() => validateCandidateFiles([{ name: "../escape.js", content: "" }]));
  assert.throws(() => validateCandidateFiles([{ name: "index.js", content: "x".repeat(250001) }]));
  assert.deepEqual(validateCandidateFiles([{ name: "index.test.js", content: "test('ok',()=>{});" }]).map(file => file.name), ["index.test.js"]);
});

test("JSON adapter parses JSON and rejects prose", () => {
  assert.deepEqual(parseJson({ output_text: '{"ok":true}' }, "test"), { ok: true });
  assert.throws(() => parseJson({ output_text: "not-json" }, "test"), /valid JSON/);
});

test("real provider callbacks are mandatory", () => {
  assert.throws(() => createCapabilityLifecycleAdapters({}), /search provider callback/);
  assert.throws(() => createCapabilityLifecycleAdapters({ search: async () => ({ results: [] }) }), /AI text provider callback/);
});

test("lifecycle adapter forwards authenticated owner and lifecycle correlation to text provider", async () => {
  let received;
  const adapters = createCapabilityLifecycleAdapters({
    search: async () => ({ results: [] }),
    generateText: async (_messages, options) => {
      received = options;
      return { output_text: JSON.stringify({ plan: { architecture: "isolated", files: [], acceptanceCriteria: [], limitations: [] } }) };
    },
    runner: async () => ({ passed: true })
  });
  const result = await adapters.design({
    goal: "Build a bounded capability",
    request: { ownerUserId: 73, constraints: [] },
    research: { summary: "Research", requirements: [], risks: [], sources: [] },
    lifecycleId: "lifecycle-test-73"
  });
  assert.equal(result.passed, true);
  assert.equal(received.ownerUserId, 73);
  assert.equal(received.lifecycleId, "lifecycle-test-73");
});
