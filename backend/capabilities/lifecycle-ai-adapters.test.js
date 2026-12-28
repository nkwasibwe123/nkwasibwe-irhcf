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


test("lifecycle research uses live external web results, deduplicates URLs and reports domain coverage", async () => {
  let searchOptions;
  let modelInput;
  const raw = [];
  for (let domainIndex = 0; domainIndex < 6; domainIndex++) {
    for (let page = 0; page < 2; page++) {
      raw.push({
        title: "Official documentation " + domainIndex + "-" + page,
        url: "https://docs" + domainIndex + ".example/page-" + page,
        snippet: "Primary documentation evidence " + domainIndex + "-" + page,
        source: "federated-web",
        publishedAt: "2026-12-20"
      });
    }
  }
  raw.push({ title: "Local cache", url: "https://cache.example/item", snippet: "not live", source: "irhcf_local_index" });
  raw.push(raw[0]);
  const adapters = createCapabilityLifecycleAdapters({
    search: async (_query, options) => { searchOptions = options; return { webSearchPerformed: true, results: raw }; },
    generateText: async messages => {
      modelInput = messages[1].content;
      return { output_text: JSON.stringify({ summary: "Six independent domains provide current documentation evidence.", requirements: ["Use official APIs"], risks: ["Check version compatibility"] }) };
    }
  });
  const result = await adapters.research({ goal: "Build a test capability", request: { constraints: [] } });
  assert.equal(searchOptions.limit, 15);
  assert.equal(searchOptions.web, true);
  assert.equal(result.passed, true);
  assert.equal(result.sources.length, 12);
  assert.equal(result.sourceCoverage.externalWebUrls, 12);
  assert.equal(result.sourceCoverage.uniqueDomains, 6);
  assert.equal(result.sourceCoverage.coverageSufficient, true);
  assert.equal(result.sources.some(item => item.source === "irhcf_local_index"), false);
  assert.match(modelInput, /"uniqueDomains":6/);
});

test("lifecycle research refuses cached-only evidence and reports actual shortfall", async () => {
  let modelCalled = false;
  const adapters = createCapabilityLifecycleAdapters({
    search: async () => ({
      webSearchPerformed: false,
      results: [{ title: "Cached", url: "https://cache.example/item", snippet: "local only", source: "irhcf_local_index" }]
    }),
    generateText: async () => { modelCalled = true; return { output_text: "{}" }; }
  });
  const result = await adapters.research({ goal: "Build capability", request: { constraints: [] } });
  assert.equal(result.passed, false);
  assert.equal(result.sourceCoverage.externalWebUrls, 0);
  assert.equal(modelCalled, false);
});
