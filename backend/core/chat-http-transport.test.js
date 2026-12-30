"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { beginChatEventStream } = require("./chat-http-transport");

function expressResponseAdapter(res) {
  return {
    status(code) { res.statusCode = code; return this; },
    set(headers) {
      for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
      return this;
    },
    flushHeaders: () => res.flushHeaders(),
    write: chunk => res.write(chunk),
    end: () => res.end(),
    once: (...args) => res.once(...args),
    get writableEnded() { return res.writableEnded; },
    get destroyed() { return res.destroyed; }
  };
}

function parseSseFrames(body) {
  return body.split("\n\n").filter(Boolean).map(frame => {
    const line = frame.split("\n").find(value => value.startsWith("data: "));
    assert.ok(line, "each SSE frame must contain a data field");
    return JSON.parse(line.slice(6));
  });
}

function startHttpTestServer(path, sendEvents) {
  const server = http.createServer((req, res) => {
    if (req.url !== path) {
      res.writeHead(404).end();
      return;
    }
    const stream = beginChatEventStream(expressResponseAdapter(res));
    sendEvents(stream);
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server)));
}

test("HTTP streaming transport emits ready, delta and final events with valid SSE headers", async t => {
  const server = await startHttpTestServer("/api/chat-stream-test", stream => {
    stream.write({ type: "ready", requestId: "req-test" });
    stream.write({ type: "delta", text: "Hello " });
    stream.write({ type: "delta", text: "world" });
    stream.end({ type: "final", data: { success: true, requestId: "req-test" } });
  });
  t.after(() => new Promise(resolve => server.close(resolve)));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/chat-stream-test`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/event-stream/);
  assert.equal(response.headers.get("cache-control"), "no-cache, no-transform");
  const events = parseSseFrames(await response.text());
  assert.deepEqual(events.map(event => event.type), ["ready", "delta", "delta", "final"]);
  assert.equal(events[1].text + events[2].text, "Hello world");
  assert.deepEqual(events[3].data, { success: true, requestId: "req-test" });
});

test("HTTP streaming transport terminates with a structured error event", async t => {
  const server = await startHttpTestServer("/api/chat-stream-error-test", stream => {
    stream.write({ type: "ready", requestId: "req-error" });
    stream.end({ type: "error", code: "PROVIDER_UNAVAILABLE", error: "No eligible zero-cost provider." });
  });
  t.after(() => new Promise(resolve => server.close(resolve)));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/chat-stream-error-test`);
  const events = parseSseFrames(await response.text());
  assert.equal(events.at(-1).type, "error");
  assert.equal(events.at(-1).code, "PROVIDER_UNAVAILABLE");
});

test("stream writer refuses writes after ending or client disconnect", () => {
  const { EventEmitter } = require("node:events");
  const response = new EventEmitter();
  response.status = () => response;
  response.set = () => response;
  response.flushHeaders = () => {};
  response.write = () => true;
  response.end = () => { response.writableEnded = true; };
  response.writableEnded = false;
  response.destroyed = false;

  const stream = beginChatEventStream(response);
  assert.equal(stream.write({ type: "ready" }), true);
  assert.equal(stream.end({ type: "final" }), true);
  assert.equal(stream.write({ type: "late" }), false);
  assert.equal(stream.end({ type: "duplicate" }), false);

  const disconnectedResponse = new EventEmitter();
  Object.assign(disconnectedResponse, {
    status() { return this; },
    set() { return this; },
    flushHeaders() {},
    write() { return true; },
    end() {},
    writableEnded: false,
    destroyed: false
  });
  const disconnectedStream = beginChatEventStream(disconnectedResponse);
  disconnectedResponse.emit("close");
  assert.equal(disconnectedStream.write({ type: "late" }), false);
  assert.equal(disconnectedStream.disconnected, true);
});
