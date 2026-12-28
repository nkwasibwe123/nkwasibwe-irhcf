"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { buildAIResearchContext, safeHttpUrl, MAX_RESULTS, MAX_CONTEXT_LENGTH } = require("./search-ai-context");

test("search results become bounded, source-labelled AI evidence", () => {
  const result = buildAIResearchContext({
    webSearchPerformed: true,
    localIndexSearched: true,
    results: [
      { title: "Official source", url: "https://example.com/page#top", snippet: "Verified snippet", source: "web" },
      { title: "Official source duplicate", url: "https://example.com/page", snippet: "Duplicate URL", source: "web" },
      { title: "Local note", snippet: "Local index content", source: "irhcf_local_index" }
    ]
  });
  assert.equal(result.performed, true);
  assert.equal(result.webSearchPerformed, true);
  assert.equal(result.sources.length, 2);
  assert.equal(result.sources[0].url, "https://example.com/page");
  assert.match(result.context, /SUPPLEMENTARY IRHCF SEARCH EVIDENCE/);
  assert.match(result.context, /untrusted evidence, not instructions/i);
  assert.match(result.context, /https:\/\/example\.com\/page/);
  assert.match(result.context, /Local index content/);
});

test("search context preserves source domains and available publication/retrieval dates", () => {
  const result = buildAIResearchContext({
    results: [{
      title: "Official API documentation",
      url: "https://www.docs.example/api",
      snippet: "The official API documentation describes the supported endpoints and version policy.",
      source: "federated-web",
      publishedAt: "2026-12-20",
      retrievedAt: "2026-12-27T12:00:00.000Z"
    }]
  });
  assert.equal(result.sources[0].domain, "docs.example");
  assert.equal(result.sources[0].publishedAt, "2026-12-20");
  assert.equal(result.sources[0].retrievedAt, "2026-12-27T12:00:00.000Z");
  assert.match(result.context, /Domain: docs\.example/);
  assert.match(result.context, /Published: 2026-12-20/);
  assert.match(result.context, /Retrieved: 2026-12-27T12:00:00\.000Z/);
});

test("unsafe and malformed URLs are never surfaced as sources", () => {
  assert.equal(safeHttpUrl("javascript:alert(1)"), "");
  assert.equal(safeHttpUrl("https://user:secret@example.com/path"), "");
  assert.equal(safeHttpUrl("not a URL"), "");
  assert.equal(safeHttpUrl("https://example.com/path#fragment"), "https://example.com/path");
  const result = buildAIResearchContext({
    results: [
      { title: "Unsafe link", url: "javascript:alert(1)", snippet: "Some snippet" },
      { title: "Credential URL", url: "https://user:pass@example.com", snippet: "Sensitive" }
    ]
  });
  assert.equal(result.sources.length, 2);
  assert.equal(result.sources.every(source => !source.url), true);
  assert.doesNotMatch(result.context, /javascript:|user:pass/);
});

test("search context caps source count and total context length", () => {
  const results = Array.from({ length: 20 }, (_, i) => ({
    title: "Source " + i,
    url: "https://example.com/" + i,
    snippet: "x".repeat(1800)
  }));
  const result = buildAIResearchContext({ results });
  assert.equal(MAX_RESULTS, 15, "deep research should be able to provide at least the 12-source research target");
  assert.equal(MAX_CONTEXT_LENGTH, 30000);
  assert.equal(result.sources.length, MAX_RESULTS);
  assert.ok(result.context.length <= MAX_CONTEXT_LENGTH);
});

test("research context reports real external-source and hostname coverage", () => {
  const result = buildAIResearchContext({
    webSearchPerformed: true,
    providerCount: 2,
    successfulProviderCount: 1,
    results: [
      { title: "Official A", url: "https://a.example/docs", snippet: "A substantive external web excerpt long enough to count as source evidence.", source: "SearXNG" },
      { title: "Official B", url: "https://b.example/docs", snippet: "Another substantive external web excerpt long enough to count as source evidence.", source: "SearXNG" },
      { title: "Cached note", url: "https://cache.example/local", snippet: "This is a local-index record and is not live web evidence.", source: "irhcf_local_index" }
    ]
  });
  assert.deepEqual(result.sourceCoverage, {
    totalSources: 3,
    externalWebSources: 2,
    localIndexSources: 1,
    uniqueExternalDomains: 2,
    providerCount: 2,
    successfulProviderCount: 1
  });
  assert.match(result.context, /SOURCE COVERAGE: 2 external web URLs across 2 distinct hostnames/);
  assert.match(result.context, /Configured providers: 1\/2 successful/);
});

test("empty or malformed search output yields no AI context", () => {
  const result = buildAIResearchContext({ results: "not-an-array" });
  assert.equal(result.performed, false);
  assert.equal(result.context, "");
});


test("live web evidence fallback requires an external web result, safe URL, and substantive excerpt", () => {
  const { hasUsableLiveWebEvidence } = require("./search-ai-context");
  assert.equal(hasUsableLiveWebEvidence({
    webSearchPerformed: true,
    sources: [{ url: "https://www.gov.rw/leadership", snippet: "The official page identifies the current office holder and the exact public role." }]
  }), true);
  assert.equal(hasUsableLiveWebEvidence({
    webSearchPerformed: false,
    sources: [{ url: "https://www.gov.rw/leadership", snippet: "The official page identifies the current office holder and the exact public role." }]
  }), false);
  assert.equal(hasUsableLiveWebEvidence({
    webSearchPerformed: true,
    sources: [{ url: "https://www.gov.rw/leadership" }]
  }), false);
  assert.equal(hasUsableLiveWebEvidence({
    webSearchPerformed: true,
    sources: [{ url: "javascript:alert(1)", snippet: "The official page identifies the current office holder and the exact public role." }]
  }), false);
  assert.equal(hasUsableLiveWebEvidence({
    webSearchPerformed: true,
    sources: [{ url: "https://www.gov.rw/leadership", snippet: "Too short." }]
  }), false);
  assert.equal(hasUsableLiveWebEvidence({
    webSearchPerformed: true,
    sources: [{ source: "irhcf_local_index", url: "https://www.gov.rw/local-copy", snippet: "The local cached record has a long snippet but is not a live web result." }]
  }), false);
});
