"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNInternetSyncProtocol, resolveNInternetSyncConflict } = require("./n-internet-sync-protocol");

test("authenticated sync envelope verifies sender, recipient, payload and HMAC", () => {
  let time = 100000;
  const protocol = createNInternetSyncProtocol({ now:() => time });
  const key = Buffer.alloc(32, 7);
  const envelope = protocol.createEnvelope({ key, from:"node-a", to:"node-b", type:"cache.manifest", payload:{ version:4, hashes:["abc"] } });
  const verified = protocol.verifyEnvelope(envelope, { key, expectedFrom:"node-a", expectedTo:"node-b" });
  assert.equal(verified.valid, true);
  assert.deepEqual(verified.payload, { version:4, hashes:["abc"] });
  assert.equal(protocol.verifyEnvelope(envelope, { key, expectedTo:"node-c" }).reason, "recipient_mismatch");
  time = envelope.expiresAt;
  assert.equal(protocol.verifyEnvelope(envelope, { key }).reason, "expired");
});

test("sync envelopes reject tampering, bad keys and replay", () => {
  const protocol = createNInternetSyncProtocol({ now:() => 50000 });
  const key = Buffer.alloc(32, 9);
  const envelope = protocol.createEnvelope({ key, from:"node-a", to:"node-b", type:"sync.delta", payload:{ sequence:2 } });
  const replayGuard = protocol.createReplayGuard({ now:() => 50000 });
  assert.equal(protocol.verifyEnvelope(envelope, { key, replayGuard }).valid, true);
  assert.equal(protocol.verifyEnvelope(envelope, { key, replayGuard }).reason, "replay_or_guard_full");
  const changed = { ...envelope, payload:{ sequence:3 } };
  assert.equal(protocol.verifyEnvelope(changed, { key }).reason, "payload_integrity_failed");
  assert.equal(protocol.verifyEnvelope(envelope, { key:Buffer.alloc(32, 8) }).reason, "signature_invalid");
});

test("replay guard refuses new messages rather than evicting unexpired nonces", () => {
  const protocol = createNInternetSyncProtocol({ now:() => 10000 });
  const key = Buffer.alloc(32, 1);
  const guard = protocol.createReplayGuard({ now:() => 10000, maxEntries:1 });
  const a = protocol.createEnvelope({ key, from:"node-a", to:"node-b", type:"sync.delta", payload:{ n:1 } });
  const b = protocol.createEnvelope({ key, from:"node-a", to:"node-b", type:"sync.delta", payload:{ n:2 } });
  assert.equal(protocol.verifyEnvelope(a, { key, replayGuard:guard }).valid, true);
  assert.equal(protocol.verifyEnvelope(b, { key, replayGuard:guard }).reason, "replay_or_guard_full");
});

test("conflict policy applies only when server version has not changed", () => {
  assert.equal(resolveNInternetSyncConflict({ baseVersion:"v1", serverVersion:"v1", localPayload:{ x:2 }, serverPayload:{ x:1 } }).action, "apply_local");
  assert.equal(resolveNInternetSyncConflict({ baseVersion:"v1", serverVersion:"v2", localPayload:{ x:2 }, serverPayload:{ x:3 } }).action, "hold_conflict");
  assert.equal(resolveNInternetSyncConflict({ baseVersion:"v1", serverVersion:"v2", localPayload:{ x:1 }, serverPayload:{ x:1 } }).action, "duplicate");
});
