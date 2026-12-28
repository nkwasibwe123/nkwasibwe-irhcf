"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { IRHCFSearchEngine, normalizeUrl, tokenize } = require("./search-engine");

test("local index ranks matching documents", async () => {
  const engine = new IRHCFSearchEngine();
  engine.indexDocument({ id: "a", title: "Rwanda renewable energy", text: "Solar energy projects in Rwanda." });
  engine.indexDocument({ id: "b", title: "Coffee farming", text: "Agriculture and export markets." });
  const result = await engine.search("Rwanda energy", { web: false });
  assert.equal(result.total, 1);
  assert.equal(result.results[0].title, "Rwanda renewable energy");
  assert.equal(result.webSearchPerformed, false);
});

test("web results are validated and provider failures reported", async () => {
  const engine = new IRHCFSearchEngine({ providers: [
    { name: "web-one", search: async () => ({ results: [
      { title: "Example", url: "https://example.com/path#section", snippet: "A result" },
      { title: "Unsafe", url: "javascript:alert(1)" }
    ] }) },
    { name: "offline", search: async () => { const e = new Error("down"); e.code = "OFFLINE"; throw e; } }
  ] });
  const result = await engine.search("example");
  assert.equal(result.webSearchPerformed, true);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].url, "https://example.com/path");
  assert.equal(result.providerErrors[0].code, "OFFLINE");
});

test("empty query and invalid document fail safely", async () => {
  const engine = new IRHCFSearchEngine();
  await assert.rejects(engine.search("   "), /query is required/);
  assert.throws(() => engine.indexDocument({ id: "x", title: "Only title" }), /required/);
  assert.equal(normalizeUrl("file:///etc/passwd"), null);
  assert.equal(normalizeUrl("https://user:secret@example.com/private"), null);
  assert.equal(normalizeUrl("https://example.com/path#section"), "https://example.com/path");
  assert.deepEqual(tokenize("Énergie à Kigali"), ["energie", "a", "kigali"]);
});

test("index capacity is enforced without blocking replacement of existing ids", () => {
  const engine = new IRHCFSearchEngine({ maxDocuments: 1 });
  engine.indexDocument({ id: "same", title: "First", text: "first body" });
  assert.equal(engine.indexDocument({ id: "same", title: "Updated", text: "updated body" }).documentCount, 1);
  assert.throws(
    () => engine.indexDocument({ id: "second", title: "Second", text: "second body" }),
    /limit reached/
  );
  assert.equal(engine.searchLocal("updated")[0].title, "Updated");
});

test("federated providers run concurrently and one slow provider cannot stall the search", async () => {
  let started = 0;
  const providers = ["fast-a", "fast-b", "slow"].map(name => ({
    name,
    search: async () => {
      started += 1;
      if (name === "slow") return new Promise(resolve => setTimeout(() => resolve({ results: [{ title: "Late", url: "https://late.example" }] }), 100));
      return { results: [{ title: name, url: "https://" + name + ".example" }] };
    }
  }));
  const engine = new IRHCFSearchEngine({ providers, providerTimeoutMs: 20 });
  const result = await engine.search("parallel");
  assert.equal(started, 3);
  assert.equal(result.successfulProviderCount, 2);
  assert.equal(result.providerErrors.length, 1);
  assert.equal(result.providerErrors[0].code, "SEARCH_PROVIDER_TIMEOUT");
  assert.equal(result.results.length, 2);
});

test("provider errors are isolated while local search remains available", async () => {
  const engine = new IRHCFSearchEngine({
    providers: [{ name: "broken", search: async () => { throw new Error("secret upstream detail"); } }]
  });
  engine.indexDocument({ id: "local", title: "Kigali local knowledge", text: "Rwanda reference record" });
  const result = await engine.search("Kigali");
  assert.equal(result.results[0].source, "irhcf_local_index");
  assert.equal(result.localIndexSearched, true);
  assert.equal(result.webSearchPerformed, false);
  assert.equal(result.providerErrors[0].code, "SEARCH_PROVIDER_FAILED");
  assert.equal(JSON.stringify(result).includes("secret upstream detail"), false);
});


test("live web results retain priority over high-scoring local-index matches", async () => {
  const engine = new IRHCFSearchEngine({ providers: [{
    name: "federated-web",
    search: async () => ({ results: [{
      title: "External source",
      url: "https://official.example/research",
      snippet: "An external source-specific excerpt with substantive research evidence.",
      score: 1
    }] })
  }] });
  engine.indexDocument({
    id: "local-high-score",
    title: "Kigali energy research",
    text: "Kigali energy research reference with many matching terms and useful local notes."
  });
  const result = await engine.search("Kigali energy research", { limit: 10, web: true });
  assert.equal(result.webSearchPerformed, true);
  assert.equal(result.results[0].source, "federated-web");
  assert.ok(result.results.some(item => item.source === "irhcf_local_index"));
});
