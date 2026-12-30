"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNInternetSyncWorker } = require("./n-internet-sync-worker");

function fakeQueue(items = []) {
  const state = { items:[...items], completed:[], retried:[], conflicts:[] };
  return {
    state,
    async claim() { return state.items.splice(0); },
    async acknowledge(id) { state.completed.push(id); return true; },
    async retry(id, code) { state.retried.push({ id, code }); return true; },
    async markConflict(id, details) { state.conflicts.push({ id, details }); return true; }
  };
}

test("worker automatically processes only explicitly registered operation types", async () => {
  const queue = fakeQueue([
    { id:"1", type:"message.send", payload:{ text:"hello" }, idempotencyKey:"msg:000001", attempts:0 },
    { id:"2", type:"unknown.operation", payload:{}, idempotencyKey:"unknown:0001", attempts:0 }
  ]);
  const delivered = [];
  const worker = createNInternetSyncWorker({
    queue,
    handlers:{ "message.send":async item => { delivered.push(item.payload.text); } },
    intervalMs:1000
  });
  const result = await worker.runOnce();
  assert.equal(result.succeeded, 1);
  assert.equal(result.unsupported, 1);
  assert.deepEqual(delivered, ["hello"]);
  assert.deepEqual(queue.state.completed, ["1"]);
  assert.equal(queue.state.retried[0].code, "NO_APPROVED_HANDLER");
  assert.equal(worker.status().running, false);
});

test("worker holds version conflicts and schedules bounded retry outcomes", async () => {
  const queue = fakeQueue([
    { id:"1", type:"profile.sync", payload:{}, idempotencyKey:"profile:00001", attempts:0 },
    { id:"2", type:"cache.sync", payload:{}, idempotencyKey:"cache:000001", attempts:0 }
  ]);
  const worker = createNInternetSyncWorker({
    queue,
    handlers:{
      "profile.sync":async () => ({ status:"conflict", code:"VERSION_MISMATCH", serverVersion:"v4" }),
      "cache.sync":async () => ({ status:"retry", code:"UPSTREAM_TIMEOUT" })
    }
  });
  const result = await worker.runOnce();
  assert.equal(result.conflicts, 1);
  assert.equal(result.retried, 1);
  assert.equal(queue.state.conflicts[0].details.serverVersion, "v4");
  assert.equal(queue.state.retried[0].code, "UPSTREAM_TIMEOUT");
});

test("handler failures are retried without terminating later operations", async () => {
  const queue = fakeQueue([
    { id:"1", type:"sync.push", payload:{}, idempotencyKey:"sync:000001", attempts:0 },
    { id:"2", type:"sync.push", payload:{}, idempotencyKey:"sync:000002", attempts:0 }
  ]);
  let calls = 0;
  const worker = createNInternetSyncWorker({
    queue,
    handlers:{ "sync.push":async () => { calls += 1; if (calls === 1) throw Object.assign(new Error("temporary"), { code:"TEMPORARY" }); } }
  });
  const result = await worker.runOnce();
  assert.equal(result.retried, 1);
  assert.equal(result.succeeded, 1);
  assert.equal(calls, 2);
});

test("worker exposes supervisor-compatible state and can stop cleanly", async () => {
  const queue = fakeQueue();
  const worker = createNInternetSyncWorker({ queue, handlers:{}, intervalMs:1000 });
  assert.equal(worker.getRuntimeState().running, false);
  await worker.start();
  assert.equal(worker.getRuntimeState().running, true);
  await worker.stop();
  assert.equal(worker.getRuntimeState().running, false);
});

test("worker rejects missing handlers and unsafe scheduler bounds", () => {
  assert.throws(() => createNInternetSyncWorker({ queue:fakeQueue() }), TypeError);
  assert.throws(() => createNInternetSyncWorker({ queue:fakeQueue(), handlers:{}, intervalMs:10 }), RangeError);
});
