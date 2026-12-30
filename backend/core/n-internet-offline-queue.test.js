"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createNInternetOfflineQueue } = require("./n-internet-offline-queue");

async function fixture(options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "n-internet-queue-"));
  let time = 100000;
  const queue = createNInternetOfflineQueue({ directory, ownerId: "test-owner", now: () => time, baseRetryMs: 1000, leaseMs: 5000, ...options });
  return { queue, directory, setTime(value) { time = value; } };
}

test("queue persists work and idempotently returns the same item", async () => {
  const f = await fixture();
  try {
    const first = await f.queue.enqueue({ idempotencyKey: "message:000001", type: "message.send", payload: { text: "hello" } });
    const duplicate = await f.queue.enqueue({ idempotencyKey: "message:000001", type: "message.send", payload: { text: "hello" } });
    assert.equal(duplicate.id, first.id);
    assert.equal(duplicate.duplicate, true);
    assert.equal((await f.queue.status()).counts.pending, 1);
    const restarted = createNInternetOfflineQueue({ directory: f.directory, ownerId: "test-owner", now: () => 100000 });
    const claimed = await restarted.claim();
    assert.equal(claimed.length, 1);
    assert.deepEqual(claimed[0].payload, { text: "hello" });
    assert.equal(await restarted.acknowledge(claimed[0].id, claimed[0].leaseToken), true);
    assert.equal((await restarted.status()).counts.done, 1);
    const replay = await restarted.enqueue({ idempotencyKey: "message:000001", type: "message.send", payload: { text: "hello" } });
    assert.equal(replay.id, first.id);
    assert.equal(replay.duplicate, true);
  } finally {
    await fs.rm(f.directory, { recursive: true, force: true });
  }
});

test("idempotency key reuse with different payload is rejected", async () => {
  const f = await fixture();
  try {
    await f.queue.enqueue({ idempotencyKey: "event:000001", type: "record.update", payload: { value: 1 } });
    await assert.rejects(
      () => f.queue.enqueue({ idempotencyKey: "event:000001", type: "record.update", payload: { value: 2 } }),
      { code: "N_INTERNET_IDEMPOTENCY_CONFLICT" }
    );
  } finally {
    await fs.rm(f.directory, { recursive: true, force: true });
  }
});

test("retry uses bounded exponential backoff and eventually dead-letters", async () => {
  const f = await fixture({ maxAttempts: 2 });
  try {
    const item = await f.queue.enqueue({ idempotencyKey: "sync:0000001", type: "sync.push", payload: { version: 3 } });
    let claimed = await f.queue.claim();
    assert.equal(claimed[0].id, item.id);
    await f.queue.retry(item.id, "UPSTREAM_TIMEOUT", claimed[0].leaseToken);
    assert.equal((await f.queue.status()).counts.pending, 1);
    f.setTime(101001);
    claimed = await f.queue.claim();
    await f.queue.retry(item.id, "UPSTREAM_TIMEOUT", claimed[0].leaseToken);
    assert.equal((await f.queue.status()).counts.dead, 1);
  } finally {
    await fs.rm(f.directory, { recursive: true, force: true });
  }
});

test("expired leases can be reclaimed but stale acknowledgements cannot", async () => {
  const f = await fixture();
  try {
    const item = await f.queue.enqueue({ idempotencyKey: "lease:0000001", type: "sync.push", payload: {} });
    const first = await f.queue.claim();
    f.setTime(first[0].leaseUntil + 1);
    assert.equal(await f.queue.acknowledge(item.id, first[0].leaseToken), false);
    const second = await f.queue.claim();
    assert.equal(second.length, 1);
    assert.equal(await f.queue.acknowledge(item.id, second[0].leaseToken), true);
  } finally {
    await fs.rm(f.directory, { recursive: true, force: true });
  }
});

test("stale lease token cannot acknowledge, retry, or conflict a reclaimed item", async () => {
  const f = await fixture();
  try {
    const item = await f.queue.enqueue({ idempotencyKey: "fence:0000001", type: "sync.push", payload: { value: 1 } });
    const oldLease = (await f.queue.claim())[0];
    f.setTime(oldLease.leaseUntil + 1);
    assert.equal(await f.queue.acknowledge(item.id, oldLease.leaseToken), false);
    assert.equal(await f.queue.retry(item.id, "EXPIRED", oldLease.leaseToken), false);
    assert.equal(await f.queue.markConflict(item.id, {}, oldLease.leaseToken), false);
    const newLease = (await f.queue.claim())[0];
    assert.equal(newLease.id, item.id);
    assert.notEqual(newLease.leaseToken, oldLease.leaseToken);
    assert.equal(await f.queue.acknowledge(item.id, oldLease.leaseToken), false);
    assert.equal(await f.queue.retry(item.id, "STALE", oldLease.leaseToken), false);
    assert.equal(await f.queue.markConflict(item.id, {}, oldLease.leaseToken), false);
    assert.equal(await f.queue.acknowledge(item.id, newLease.leaseToken), true);
  } finally {
    await fs.rm(f.directory, { recursive: true, force: true });
  }
});

test("malformed fencing tokens fail closed without throwing", async () => {
  const f = await fixture();
  try {
    const item = await f.queue.enqueue({idempotencyKey:"token:0000001",type:"sync.push",payload:{}});
    const lease = (await f.queue.claim())[0];
    assert.equal(await f.queue.acknowledge(item.id, "x"), false);
    assert.equal(await f.queue.retry(item.id, "BAD_TOKEN", "x"), false);
    assert.equal(await f.queue.markConflict(item.id, {}, "x"), false);
    assert.equal(await f.queue.acknowledge(item.id, lease.leaseToken), true);
  } finally {
    await fs.rm(f.directory,{recursive:true,force:true});
  }
});

test("repeated worker crashes eventually dead-letter an expired lease", async () => {
  const f = await fixture({ maxAttempts:2 });
  try {
    await f.queue.enqueue({ idempotencyKey:"crash:0000001",type:"sync.push",payload:{} });
    const first=(await f.queue.claim())[0];
    f.setTime(first.leaseUntil+1);
    const second=(await f.queue.claim())[0];
    assert.equal(second.attempts,1);
    f.setTime(second.leaseUntil+1);
    assert.deepEqual(await f.queue.claim(),[]);
    assert.equal((await f.queue.status()).counts.dead,1);
  } finally {
    await fs.rm(f.directory,{recursive:true,force:true});
  }
});

test("concurrent local claims are serialized so one item is leased only once", async () => {
  const f = await fixture();
  try {
    const item = await f.queue.enqueue({ idempotencyKey: "race:00000001", type: "sync.push", payload: { value: 1 } });
    const [first, second] = await Promise.all([f.queue.claim(1), f.queue.claim(1)]);
    assert.equal(first.length + second.length, 1);
    assert.equal((first[0] || second[0]).id, item.id);
  } finally {
    await fs.rm(f.directory, { recursive: true, force: true });
  }
});

test("conflicts are held for explicit resolution and never overwritten automatically", async () => {
  const f = await fixture();
  try {
    const item = await f.queue.enqueue({ idempotencyKey: "conflict:000001", type: "profile.sync", payload: { displayName: "A" } });
    const lease = (await f.queue.claim())[0];
    assert.equal(await f.queue.markConflict(item.id, { code: "VERSION_MISMATCH", serverVersion: "v2" }, lease.leaseToken), true);
    assert.equal((await f.queue.status()).counts.conflict, 1);
    await assert.rejects(() => f.queue.resolveConflict(item.id, { action: "overwrite" }), TypeError);
    assert.equal(await f.queue.resolveConflict(item.id, { action: "retry" }), true);
    assert.equal((await f.queue.status()).counts.pending, 1);
  } finally {
    await fs.rm(f.directory, { recursive: true, force: true });
  }
});

test("queue rejects invalid paths, types, and oversized payloads", async () => {
  const f = await fixture({ maxPayloadBytes: 8 });
  try {
    await assert.rejects(() => f.queue.enqueue({ idempotencyKey: "short", type: "x", payload: {} }), TypeError);
    await assert.rejects(() => f.queue.enqueue({ idempotencyKey: "payload:0001", type: "message.send", payload: { text: "this is too long" } }), RangeError);
    await assert.rejects(() => f.queue.acknowledge("../escape"), TypeError);
  } finally {
    await fs.rm(f.directory, { recursive: true, force: true });
  }
});
