"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createPostgresAuditStore, normalizeEvent } = require("./hand-of-god-postgres-audit-store");

function fakePool() {
  const rows = [];
  const calls = [];
  return {
    rows, calls,
    async connect() {
      return {
        async query(sql, params = []) {
          calls.push({ sql, params });
          if (sql.includes("SELECT sequence, event_hash")) {
            const row = rows.filter(x => x.plan_id === params[0]).sort((a,b) => Number(b.sequence)-Number(a.sequence))[0];
            return { rows: row ? [{ sequence: row.sequence, event_hash: row.event_hash }] : [] };
          }
          if (sql.includes("INSERT INTO hand_of_god_audit_events")) {
            const row = {
              event_id: params[0], plan_id: params[1], sequence: params[2], event_type: params[3],
              actor_id: params[4], occurred_at: params[5], details: JSON.parse(params[6]),
              previous_hash: params[7], event_hash: params[8]
            };
            rows.push(row);
            return { rows: [row] };
          }
          return { rows: [] };
        },
        release() {}
      };
    },
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes("SELECT sequence, event_hash")) {
        const row = rows.filter(x => x.plan_id === params[0]).sort((a,b) => Number(b.sequence)-Number(a.sequence))[0];
        return { rows: row ? [{ sequence: row.sequence, event_hash: row.event_hash }] : [] };
      }
      if (sql.includes("SELECT event_id, plan_id")) {
        return { rows: rows.filter(x => x.plan_id === params[0] && Number(x.sequence) > params[1]).sort((a,b) => Number(a.sequence)-Number(b.sequence)).slice(0, params[2]) };
      }
      return { rows: [] };
    }
  };
}

test("persists ordered events with a verifiable per-plan hash chain", async () => {
  const pool = fakePool(), store = createPostgresAuditStore(pool);
  const first = await store.append({ planId: "plan-1", actorId: "owner", eventType: "plan_created", details: { status: "ready", apiToken: "do-not-store" } });
  const second = await store.append({ planId: "plan-1", actorId: "worker-1", eventType: "part_claimed", details: { partId: "part-1" } });
  assert.equal(Number(first.sequence), 1);
  assert.equal(Number(second.sequence), 2);
  assert.equal(first.details.apiToken, "[REDACTED]");
  const events = await store.list("plan-1");
  assert.equal(events.length, 2);
  assert.deepEqual(await store.getCheckpoint("plan-1"), { sequence: 2, hash: second.event_hash });
  assert.equal(store.verifyChain(events), true);
  assert.equal(store.verifyChain(events.slice(1), { previousSequence: 1, previousHash: first.event_hash }), true);
  events[1].details.partId = "tampered";
  assert.equal(store.verifyChain(events), false);
  assert.ok(pool.calls.some(x => x.sql.includes("pg_advisory_xact_lock")));
});

test("rejects invalid event fields and unsafe payloads", async () => {
  assert.throws(() => normalizeEvent({ planId: "*", actorId: "owner", eventType: "bad event" }));
  assert.throws(() => normalizeEvent({ planId: "p1", actorId: "owner", eventType: "ok", details: { nested: undefined } }));
  const cyclic = {}; cyclic.self = cyclic;
  assert.throws(() => normalizeEvent({ planId: "p1", actorId: "owner", eventType: "ok", details: { when: new Date() } }), /plain JSON objects/);
  assert.throws(() => normalizeEvent({ planId: "p1", actorId: "owner", eventType: "ok", details: cyclic }), /cycles/);
  let deep = { value: 1 }; for (let i = 0; i < 40; i += 1) deep = { nested: deep };
  assert.throws(() => normalizeEvent({ planId: "p1", actorId: "owner", eventType: "ok", details: deep }), /nesting depth/);
  const store = createPostgresAuditStore(fakePool());
  await assert.rejects(store.list("p1", { limit: 501 }), /limit/);
});

test("rolls back failed writes and releases the database client", async () => {
  let released = false, rolledBack = false;
  const pool = { async query() { return { rows: [] }; }, async connect() { return { async query(sql) { if (sql === "ROLLBACK") rolledBack = true; if (sql.includes("INSERT INTO")) throw new Error("disk full"); return { rows: [] }; }, release() { released = true; } }; } };
  const store = createPostgresAuditStore(pool);
  await assert.rejects(store.append({ planId: "p1", actorId: "owner", eventType: "test_event" }), /disk full/);
  assert.equal(rolledBack, true);
  assert.equal(released, true);
});
