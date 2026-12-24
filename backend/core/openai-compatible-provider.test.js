"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createOpenAICompatibleGenerator } = require("./openai-compatible-provider");

test("OpenAI-compatible free provider normalizes assistant content", async () => {
  let request;
  const generator = createOpenAICompatibleGenerator({
    name: "openrouter",
    baseURL: "https://openrouter.ai/api/v1",
    apiKey: "test-key",
    model: "openrouter/free",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify({
        model: "test-model",
        choices: [{ message: { role: "assistant", content: "Muraho neza." } }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
  });

  const result = await generator.generateText([{ role: "user", content: "Muraho" }]);
  assert.equal(generator.configured, true);
  assert.equal(request.url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(request.options.headers.authorization, "Bearer test-key");
  assert.equal(result.choices[0].message.content, "Muraho neza.");
  assert.equal(result.provider, "openrouter");
});

test("provider is not configured when credentials or model are missing", async () => {
  const generator = createOpenAICompatibleGenerator({
    name: "sambanova",
    baseURL: "https://api.sambanova.ai/v1",
    apiKey: "",
    model: "some-model"
  });
  assert.equal(generator.configured, false);
  await assert.rejects(() => generator.generateText([{ role: "user", content: "Hi" }]), {
    code: "SAMBANOVA_NOT_CONFIGURED"
  });
});

test("provider HTTP 429 is surfaced as retryable for failover", async () => {
  const generator = createOpenAICompatibleGenerator({
    name: "cloudflare",
    baseURL: "https://example.com/client/v4/accounts/a/ai/v1",
    apiKey: "test-key",
    model: "@cf/test/model",
    fetchImpl: async () => new Response("rate limited", { status: 429 })
  });
  await assert.rejects(
    () => generator.generateText([{ role: "user", content: "Hi" }]),
    error => error.status === 429 && error.retryable === true
  );
});


test("provider credentials and protocol headers cannot be overridden by extra headers", async () => {
  let request;
  const generator = createOpenAICompatibleGenerator({
    name: "openrouter",
    baseURL: "https://openrouter.ai/api/v1",
    apiKey: "configured-key",
    model: "openrouter/free",
    headers: {
      authorization: "Bearer attacker-controlled",
      "content-type": "text/plain",
      accept: "text/plain",
      "x-client-id": "irhcf-test"
    },
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify({
        choices: [{ message: { role: "assistant", content: "OK" } }]
      }), { status: 200 });
    }
  });

  await generator.generateText([{ role: "user", content: "Hello" }]);
  assert.equal(request.options.headers.authorization, "Bearer configured-key");
  assert.equal(request.options.headers["content-type"], "application/json");
  assert.equal(request.options.headers.accept, "application/json");
  assert.equal(request.options.headers["x-client-id"], "irhcf-test");
});
