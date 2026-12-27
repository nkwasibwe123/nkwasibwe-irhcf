"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  readSSEEvents,
  readOpenAICompatibleSSE,
  readGeminiSSE,
  readOpenAIAsyncIterable
} = require("./provider-streaming");

function responseFromChunks(chunks, status = 200) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    }
  });
  return { ok: status >= 200 && status < 300, status, body: stream };
}

test("SSE parser handles chunk boundaries, comments and [DONE]", async () => {
  const response = responseFromChunks(["data: {\"choices\":[", "{\"delta\":{\"content\":\"Hi\"}}]}\r", "\n\r\ndata: [DONE]\n\n"]);
  const events = [];
  for await (const event of readSSEEvents(response.body)) events.push(event);
  assert.equal(events.length, 2);
  assert.match(events[0].data, /Hi/);
  assert.equal(events[1].done, true);
});

test("OpenAI-compatible cloud stream emits tokens and returns normalized response", async () => {
  const chunks = [
    'data: {"choices":[{"delta":{"role":"assistant","content":"Muraho "}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"Isi"}}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
    'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":4,"total_tokens":16}}\n\n',
    "data: [DONE]\n\n"
  ];
  const tokens = [];
  const result = await readOpenAICompatibleSSE(responseFromChunks(chunks), token => tokens.push(token));
  assert.deepEqual(tokens, ["Muraho ", "Isi"]);
  assert.equal(result.choices[0].message.content, "Muraho Isi");
  assert.equal(result.choices[0].finish_reason, "stop");
  assert.deepEqual(result.usage, { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 });
});

test("OpenAI-compatible stream reconstructs fragmented tool calls", async () => {
  const chunks = [
    "data: " + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "mem", arguments: '{"a":' } }] } }] }) + "\n\n",
    "data: " + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "ory.save", arguments: "1}" } }] } }] }) + "\n\n",
    "data: [DONE]\n\n"
  ];
  const result = await readOpenAICompatibleSSE(responseFromChunks(chunks));
  assert.equal(result.choices[0].message.tool_calls[0].function.name, "memory.save");
  assert.equal(result.choices[0].message.tool_calls[0].function.arguments, '{"a":1}');
});

test("Gemini stream preserves text and grounding metadata", async () => {
  const chunks = [
    'data: {"candidates":[{"content":{"parts":[{"text":"Amakuru "}]}}]}\n\n',
    'data: {"candidates":[{"content":{"parts":[{"text":"meza"}]},"groundingMetadata":{"groundingChunks":[{"web":{"uri":"https://example.org"}}]}}]}\n\n',
    'data: {"usageMetadata":{"promptTokenCount":9,"candidatesTokenCount":3,"totalTokenCount":12}}\n\n'
  ];
  const tokens = [];
  const result = await readGeminiSSE(responseFromChunks(chunks), token => tokens.push(token));
  assert.deepEqual(tokens, ["Amakuru ", "meza"]);
  assert.equal(result.candidates[0].content.parts.map(part => part.text).join(""), "Amakuru meza");
  assert.equal(result.candidates[0].groundingMetadata.groundingChunks.length, 1);
  assert.deepEqual(result.usageMetadata, { promptTokenCount: 9, candidatesTokenCount: 3, totalTokenCount: 12 });
});

test("OpenAI SDK async iterable is streamed without losing the final message", async () => {
  async function* chunks() {
    yield { choices: [{ delta: { content: "Hello" } }] };
    yield { choices: [{ delta: { content: " there" }, finish_reason: "stop" }] };
    yield { choices: [], usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } };
  }
  const tokens = [];
  const result = await readOpenAIAsyncIterable(chunks(), token => tokens.push(token));
  assert.deepEqual(tokens, ["Hello", " there"]);
  assert.equal(result.choices[0].message.content, "Hello there");
  assert.deepEqual(result.usage, { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 });
});

test("provider stream errors are explicit and empty streams are rejected", async () => {
  await assert.rejects(
    readOpenAICompatibleSSE(responseFromChunks(["data: {\"choices\":[]}\n\n"])),
    error => error.code === "PROVIDER_STREAM_EMPTY"
  );
  await assert.rejects(
    readOpenAICompatibleSSE(responseFromChunks(["data: [DONE]\n\n"], 429)),
    error => error.code === "PROVIDER_STREAM_HTTP_ERROR"
  );
});
