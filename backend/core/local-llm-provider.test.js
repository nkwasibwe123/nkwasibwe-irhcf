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
  assert.equal(request.body.messages[0].content, "/no_think hello");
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
