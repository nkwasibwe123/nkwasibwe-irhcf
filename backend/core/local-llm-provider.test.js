"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { getLocalModelConfig, createLocalModelGenerator, isPrivateOrLoopbackHost } = require("./local-llm-provider");

test("local model config requires endpoint and model", () => {
  assert.equal(getLocalModelConfig({}).configured, false);
  assert.equal(getLocalModelConfig({ IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:11434/v1", IRHCF_LOCAL_LLM_MODEL: "qwen2.5-coder" }).configured, true);
});

test("remote model endpoint requires HTTPS and URL must not contain credentials", () => {
  assert.throws(() => getLocalModelConfig({
    IRHCF_LOCAL_LLM_BASE_URL: "http://model.example.com/v1",
    IRHCF_LOCAL_LLM_MODEL: "model"
  }), error => error.code === "LOCAL_LLM_HTTPS_REQUIRED");
  assert.throws(() => getLocalModelConfig({
    IRHCF_LOCAL_LLM_BASE_URL: "https://user:pass@model.example.com/v1",
    IRHCF_LOCAL_LLM_MODEL: "model"
  }), error => error.code === "LOCAL_LLM_URL_INVALID");
});

test("private network detection is limited to loopback and RFC1918/link-local IPv4", () => {
  assert.equal(isPrivateOrLoopbackHost("192.168.1.10"), true);
  assert.equal(isPrivateOrLoopbackHost("10.0.0.5"), true);
  assert.equal(isPrivateOrLoopbackHost("172.31.2.4"), true);
  assert.equal(isPrivateOrLoopbackHost("8.8.8.8"), false);
});

test("local generator calls OpenAI-compatible endpoint and extracts assistant content", async () => {
  let request;
  const generator = createLocalModelGenerator({
    env: {
      IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:11434/v1",
      IRHCF_LOCAL_LLM_MODEL: "qwen2.5-coder:7b"
    },
    fetchImpl: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({ choices: [{ message: { content: "local response" } }] })
      };
    }
  });
  const result = await generator.generateText([{ role: "user", content: "hello" }], { maxTokens: 1000 });
  assert.equal(request.url, "http://127.0.0.1:11434/v1/chat/completions");
  assert.equal(request.body.model, "qwen2.5-coder:7b");
  assert.equal(result.choices[0].message.content, "local response");
  assert.equal(result.provider, "local");
});

test("local generator handles authorization, bad responses and unreachable endpoints", async () => {
  const env = {
    IRHCF_LOCAL_LLM_BASE_URL: "https://model.example.com/v1",
    IRHCF_LOCAL_LLM_MODEL: "model",
    IRHCF_LOCAL_LLM_API_KEY: "local-secret"
  };
  const authorized = createLocalModelGenerator({
    env,
    fetchImpl: async (_url, options) => {
      assert.equal(options.headers.authorization, "Bearer local-secret");
      return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: "ok" } }] }) };
    }
  });
  assert.equal((await authorized.generateText([{ role: "user", content: "x" }])).choices[0].message.content, "ok");
  const bad = createLocalModelGenerator({ env, fetchImpl: async () => ({ ok: true, status: 200, text: async () => "{}" }) });
  await assert.rejects(bad.generateText([{ role: "user", content: "x" }]), error => error.code === "LOCAL_LLM_EMPTY_RESPONSE");
  const down = createLocalModelGenerator({ env, fetchImpl: async () => { throw new Error("offline"); } });
  await assert.rejects(down.generateText([{ role: "user", content: "x" }]), /offline/);
});


test("local model response streaming is bounded before the full body is buffered", async () => {
  const { readBoundedResponseText, MAX_RESPONSE_BYTES } = require("./local-llm-provider");
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("a".repeat(MAX_RESPONSE_BYTES)));
      controller.enqueue(new TextEncoder().encode("b"));
    },
    cancel() { cancelled = true; }
  });
  await assert.rejects(
    readBoundedResponseText({ body, headers: { get: () => null } }),
    error => error.code === "LOCAL_LLM_RESPONSE_TOO_LARGE"
  );
  assert.equal(cancelled, true);
});

test("local model response rejects an oversized declared content length without reading", async () => {
  const { readBoundedResponseText, MAX_RESPONSE_BYTES } = require("./local-llm-provider");
  let cancelled = false;
  const body = { cancel: async () => { cancelled = true; } };
  await assert.rejects(
    readBoundedResponseText({ body, headers: { get: name => name === "content-length" ? String(MAX_RESPONSE_BYTES + 1) : null } }),
    error => error.code === "LOCAL_LLM_RESPONSE_TOO_LARGE"
  );
  assert.equal(cancelled, true);
});

test("local model response stream decodes split UTF-8 safely", async () => {
  const { readBoundedResponseText } = require("./local-llm-provider");
  const bytes = new TextEncoder().encode("Rwanda 🇷🇼");
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, 8));
      controller.enqueue(bytes.slice(8));
      controller.close();
    }
  });
  assert.equal(await readBoundedResponseText({ body, headers: { get: () => null } }), "Rwanda 🇷🇼");
});


test("local generator rejects oversized requests before calling the model", async () => {
  const { createLocalModelGenerator, MAX_REQUEST_BYTES } = require("./local-llm-provider");
  let called = false;
  const generator = createLocalModelGenerator({
    env: {
      IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:11434/v1",
      IRHCF_LOCAL_LLM_MODEL: "local-model"
    },
    fetchImpl: async () => {
      called = true;
      throw new Error("fetch must not be called");
    }
  });
  await assert.rejects(
    generator.generateText([{ role: "user", content: "x".repeat(MAX_REQUEST_BYTES) }]),
    error => error.code === "LOCAL_LLM_REQUEST_TOO_LARGE"
  );
  assert.equal(called, false);
});

test("local generator bounds the number of chat messages", async () => {
  const { createLocalModelGenerator, MAX_MESSAGE_COUNT } = require("./local-llm-provider");
  const generator = createLocalModelGenerator({
    env: {
      IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:11434/v1",
      IRHCF_LOCAL_LLM_MODEL: "local-model"
    },
    fetchImpl: async () => { throw new Error("fetch must not be called"); }
  });
  const messages = Array.from({ length: MAX_MESSAGE_COUNT + 1 }, () => ({ role: "user", content: "x" }));
  await assert.rejects(
    generator.generateText(messages),
    error => error.code === "LOCAL_LLM_REQUEST_TOO_LARGE"
  );
});
