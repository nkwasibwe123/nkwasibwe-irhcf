"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Pool } = require("pg");
const { createPostgresAuditStore } = require("./hand-of-god-postgres-audit-store");

test("real PostgreSQL persists, verifies, and protects HAND OF GOD audit events", async (t) => {
  if (!process.env.DATABASE_URL) {
    t.skip("DATABASE_URL is required for the PostgreSQL integration test");
    return;
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  t.after(() => pool.end());
  const store = createPostgresAuditStore(pool);
  const planId = "audit-it-" + randomUUID();
  await store.append({ planId, actorId: "owner", eventType: "integration_started", details: { testRun: true } });
  await store.append({ planId, actorId: "worker", eventType: "integration_checked", details: { evidenceRef: "test:evidence" } });
  const events = await store.list(planId);
  assert.equal(events.length, 2);
  assert.equal(store.verifyChain(events), true);
  await assert.rejects(
    pool.query("UPDATE hand_of_god_audit_events SET event_type='tampered' WHERE plan_id=$1", [planId]),
    /append-only/
  );
  const afterAttempt = await store.list(planId);
  assert.equal(store.verifyChain(afterAttempt), true);
});
