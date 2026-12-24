"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { startSseHeartbeat, DEFAULT_HEARTBEAT_INTERVAL_MS } = require("./sse-heartbeat");

function response() {
  const emitter = new EventEmitter();
  emitter.writableEnded = false;
  emitter.destroyed = false;
  emitter.frames = [];
  emitter.write = frame => { emitter.frames.push(frame); return true; };
  return emitter;
}

test("SSE heartbeat writes comment frames and uses a bounded default interval", () => {
  const res = response();
  let tick;
  let interval = null;
  const stop = startSseHeartbeat(res, {
    setIntervalImpl(callback, ms) { tick = callback; interval = ms; return 7; },
    clearIntervalImpl(id) { assert.equal(id, 7); }
  });
  assert.equal(interval, DEFAULT_HEARTBEAT_INTERVAL_MS);
  tick();
  assert.deepEqual(res.frames, [": keep-alive\\n\\n"]);
  stop();
  stop();
});

test("SSE heartbeat stops after the response closes", () => {
  const res = response();
  let tick;
  let cleared = 0;
  startSseHeartbeat(res, {
    setIntervalImpl(callback) { tick = callback; return 9; },
    clearIntervalImpl(id) { assert.equal(id, 9); cleared += 1; }
  });
  res.emit("close");
  tick();
  assert.equal(cleared, 1);
  assert.deepEqual(res.frames, []);
});

test("SSE heartbeat stops when writes fail or the response is destroyed", () => {
  const res = response();
  let tick;
  let cleared = 0;
  res.write = () => { throw new Error("socket closed"); };
  startSseHeartbeat(res, {
    intervalMs: 500,
    setIntervalImpl(callback) { tick = callback; return 11; },
    clearIntervalImpl() { cleared += 1; }
  });
  tick();
  tick();
  assert.equal(cleared, 1);
});
