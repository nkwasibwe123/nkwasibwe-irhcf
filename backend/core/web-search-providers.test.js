"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createWebSearchProviders } = require("./web-search-providers");

test("no paid provider is configured when no search environment variables exist", () => {
  assert.deepEqual(createWebSearchProviders({ env: {}, fetchImpl: async () => {} }), []);
});

test("self-hosted SearXNG provider normalizes results without an API key", async () => {
  let requestedUrl;
  const [provider] = createWebSearchProviders({
    env: { SEARXNG_BASE_URL: "https://search.example.test/" },
    fetchImpl: async url => {
      requestedUrl = new URL(url);
      return {
        ok: true,
        json: async () => ({ results: [
          { title: "IRHCF result", url: "https://example.com/page", content: "A useful snippet" },
          { title: "Unsafe scheme", url: "javascript:alert(1)", content: "Must be discarded" }
        ] })
      };
    }
  });
  assert.equal(provider.name, "Self-hosted SearXNG");
  const result = await provider.search({ query: "IRHCF", limit: 5, language: "en" });
  assert.equal(requestedUrl.pathname, "/search");
  assert.equal(requestedUrl.searchParams.get("q"), "IRHCF");
  assert.equal(requestedUrl.searchParams.get("format"), "json");
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].snippet, "A useful snippet");
});

test("invalid self-hosted search URL is rejected", () => {
  assert.throws(
    () => createWebSearchProviders({ env: { SEARXNG_BASE_URL: "file:///tmp/search" } }),
    /valid HTTP\(S\) URL/
  );
});

test("Brave API key alone cannot enable a potentially metered provider", () => {
  const providers = createWebSearchProviders({
    env: { BRAVE_SEARCH_API_KEY: "test-secret" },
    fetchImpl: async () => { throw new Error("A metered provider must not be called."); }
  });
  assert.deepEqual(providers, []);
});

test("default Brave LLM Context mode normalizes grounding snippets for AI", async () => {
  let requestedUrl;
  let requestOptions;
  const providers = createWebSearchProviders({
    env: { BRAVE_SEARCH_API_KEY: "test-secret", BRAVE_SEARCH_FREE_QUOTA_CONFIRMED: "true" },
    fetchImpl: async (url, options) => {
      requestedUrl = new URL(url);
      requestOptions = options;
      return {
        ok: true,
        json: async () => ({
          grounding: { generic: [
            { title: "IRHCF example", url: "https://example.com", snippets: ["First snippet", "Second snippet"] }
          ] },
          sources: { "https://example.com": { title: "IRHCF example", hostname: "example.com" } }
        })
      };
    }
  });
  assert.equal(providers.length, 1);
  assert.equal(providers[0].name, "Brave LLM Context");
  const result = await providers[0].search({ query: "IRHCF", limit: 5, language: "en" });
  assert.equal(result.results[0].title, "IRHCF example");
  assert.equal(result.results[0].url, "https://example.com");
  assert.equal(result.results[0].snippet, "First snippet\nSecond snippet");
  assert.equal(requestedUrl.pathname, "/res/v1/llm/context");
  assert.equal(requestedUrl.searchParams.get("q"), "IRHCF");
  assert.equal(requestedUrl.searchParams.get("search_lang"), "en");
  assert.equal(requestOptions.headers["X-Subscription-Token"], "test-secret");
  assert.equal(requestOptions.signal instanceof AbortSignal, true);
});

test("BRAVE_SEARCH_MODE=web uses ranked web search results", async () => {
  let requestedUrl;
  const [provider] = createWebSearchProviders({
    env: { BRAVE_SEARCH_API_KEY: "test-secret", BRAVE_SEARCH_FREE_QUOTA_CONFIRMED: "true", BRAVE_SEARCH_MODE: "web" },
    fetchImpl: async url => {
      requestedUrl = new URL(url);
      return {
        ok: true,
        json: async () => ({ web: { results: [
          { title: "Web result", url: "https://example.com", description: "A test result" }
        ] } })
      };
    }
  });
  const result = await provider.search({ query: "IRHCF", limit: 5 });
  assert.equal(provider.name, "Brave Web Search");
  assert.equal(requestedUrl.pathname, "/res/v1/web/search");
  assert.equal(requestedUrl.searchParams.get("count"), "5");
  assert.equal(result.results[0].snippet, "A test result");
});

test("Brave provider reports upstream errors without exposing credentials", async () => {
  const [provider] = createWebSearchProviders({
    env: { BRAVE_SEARCH_API_KEY: "secret", BRAVE_SEARCH_FREE_QUOTA_CONFIRMED: "true" },
    fetchImpl: async () => ({ ok: false, status: 429 })
  });
  await assert.rejects(provider.search({ query: "test" }), error => error.code === "SEARCH_RATE_LIMITED");
});
