"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { getLocalModelConfig, createLocalModelGenerator, isPrivateOrLoopbackHost } = require("./local-llm-provider");

test("local model config requires endpoint and model", () => {
  assert.equal(getLocalModelConfig({}).configured, false);
  assert.equal(getLocalModelConfig({ IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:11434/v1", IRHCF_LOCAL_LLM_MODEL: "qwen2.5-coder" }).configured, true);
});

test("public model endpoints are blocked even when HTTPS; private endpoints may use HTTP", () => {
  assert.throws(() => getLocalModelConfig({
    IRHCF_LOCAL_LLM_BASE_URL: "https://api.example.com/v1",
    IRHCF_LOCAL_LLM_MODEL: "model"
  }), error => error.code === "LOCAL_LLM_PUBLIC_ENDPOINT_BLOCKED");
  assert.equal(getLocalModelConfig({
    IRHCF_LOCAL_LLM_BASE_URL: "http://ollama.internal:11434/v1",
    IRHCF_LOCAL_LLM_MODEL: "model"
  }).configured, true);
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
  assert.equal(isPrivateOrLoopbackHost("api.example.com"), false);
  assert.equal(isPrivateOrLoopbackHost("ollama.internal"), true);
  assert.equal(isPrivateOrLoopbackHost("fd00::1"), true);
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


test("local generator streams OpenAI-compatible SSE deltas and returns the assembled response", async () => {
  let requestBody;
  const encoder = new TextEncoder();
  const events = [
    'data: {"choices":[{"delta":{"content":"Muraho "},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"delta":{"content":"isi"},"finish_reason":null}]}\n\n',
    'data: [DONE]\n\n'
  ];
  const stream = new ReadableStream({
    start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(event));
      controller.close();
    }
  });
  const generator = createLocalModelGenerator({
    env: {
      IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:8080/v1",
      IRHCF_LOCAL_LLM_MODEL: "nkwasibwe-local"
    },
    fetchImpl: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      assert.equal(options.headers.accept, "text/event-stream");
      return { ok: true, status: 200, body: stream };
    }
  });
  const chunks = [];
  const result = await generator.generateText(
    [{ role: "user", content: "Bwira" }],
    { maxTokens: 700, onToken: chunk => chunks.push(chunk) }
  );
  assert.equal(requestBody.stream, true);
  assert.deepEqual(chunks, ["Muraho ", "isi"]);
  assert.equal(result.choices[0].message.content, "Muraho isi");
  assert.equal(result.provider, "local");
});

test("local generator rejects malformed SSE events", async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("data: not-json\n\n"));
      controller.close();
    }
  });
  const generator = createLocalModelGenerator({
    env: {
      IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:8080/v1",
      IRHCF_LOCAL_LLM_MODEL: "nkwasibwe-local"
    },
    fetchImpl: async () => ({ ok: true, status: 200, body: stream })
  });
  await assert.rejects(
    generator.generateText([{ role: "user", content: "test" }], { onToken() {} }),
    error => error.code === "LOCAL_LLM_INVALID_STREAM_EVENT"
  );
});


test("Qwen3 local alias automatically adds no-think suffix to the last user message", async () => {
  let requestBody;
  const generator = createLocalModelGenerator({
    env: {
      IRHCF_LOCAL_LLM_BASE_URL: "http://127.0.0.1:8080/v1",
      IRHCF_LOCAL_LLM_MODEL: "nkwasibwe-local"
    },
    fetchImpl: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: "Igisubizo" } }] }) };
    }
  });
  await generator.generateText([
    { role: "system", content: "You are helpful." },
    { role: "user", content: "Sobanura AI." }
  ]);
  assert.equal(requestBody.messages[1].content, "Sobanura AI.\n/no_think");
});
