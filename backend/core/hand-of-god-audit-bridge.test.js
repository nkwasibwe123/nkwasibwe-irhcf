"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createHandOfGodAuditBridge } = require("./hand-of-god-audit-bridge");

function fakeRuntime() {
  const events = [];
  let value = 0;
  return {
    increment(actorId) {
      value += 1;
      events.push({ sequence: events.length + 1, type: "value-incremented", actorId, at: "2026-12-27T00:00:00.000Z", details: { value } });
      return value;
    },
    getValue() { return value; },
    getAuditLog(after = 0) { return events.filter(x => x.sequence > after); }
  };
}

test("bridges newly emitted runtime events to durable audit storage in order", async () => {
  const saved = [];
  const runtime = fakeRuntime();
  const bridge = createHandOfGodAuditBridge(runtime, {
    store: { async append(event) { saved.push(event); } },
    source: "test_runtime",
    mutatingMethods: ["increment"],
    partitionForCall: () => "plan-1",
    actorIdForEvent: event => event.actorId,
    planIdForEvent: () => "plan-1",
    readEvents: (r, method, args, cursor) => r.getAuditLog(cursor)
  });
  assert.equal(await bridge.runtime.increment("owner"), 1);
  assert.equal(await bridge.runtime.increment("owner"), 2);
  assert.equal(saved.length, 2);
  assert.equal(saved[0].eventType, "value_incremented");
  assert.equal(saved[1].details.details.value, 2);
  assert.equal(bridge.isQuarantined(), false);
});

test("quarantines runtime and rejects future commands when audit persistence fails", async () => {
  const runtime = fakeRuntime();
  const bridge = createHandOfGodAuditBridge(runtime, {
    store: { async append() { throw new Error("database unavailable"); } },
    mutatingMethods: ["increment"],
    actorIdForEvent: event => event.actorId,
    planIdForEvent: () => "plan-1",
    partitionForCall: () => "plan-1",
    readEvents: (r, method, args, cursor) => r.getAuditLog(cursor)
  });
  await assert.rejects(bridge.runtime.increment("owner"), /Audit persistence failed/);
  assert.equal(bridge.isQuarantined(), true);
  await assert.rejects(bridge.runtime.increment("owner"), /quarantined/);
  assert.equal(runtime.getValue(), 1, "the already-applied in-memory mutation is not rolled back");
});

test("requires actor and plan identity resolvers", () => {
  assert.throws(() => createHandOfGodAuditBridge(fakeRuntime(), { store: { append() {} }, mutatingMethods: [] }), /actorIdForEvent/);
});
