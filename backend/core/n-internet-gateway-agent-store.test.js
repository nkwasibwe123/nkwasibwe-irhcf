"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createNInternetGatewayAgentStore } = require("./n-internet-gateway-agent-store");

const gatewayId = "123e4567-e89b-42d3-a456-426614174000";
const now = Date.parse("2026-12-30T22:00:00.000Z");

function makePool() {
  let latest = 0;
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.includes("MAX(sequence)")) return { rows:[{ sequence:latest || null }] };
      if (sql.includes("INSERT INTO n_internet_gateway_agent_meters")) {
        latest = values[2];
        return { rows:[{ gateway_id:values[0], session_id:values[1], sequence:String(values[2]),
          captured_at:values[3], rx_bytes:String(values[4]), tx_bytes:String(values[5]), recorded_at:values[3] }] };
      }
      return { rows:[] };
    },
    release() {}
  };
  return { calls, async query(sql) { calls.push({sql}); return {rows:[]}; }, async connect() { return client; } };
}

test("stores authenticated gateway snapshots durably with a monotonic session sequence", async () => {
  const pool = makePool();
  const store = createNInternetGatewayAgentStore(pool,{now:()=>now});
  const result = await store.record({gatewayId,sessionId:"session-a",sequence:1,capturedAt:"2026-12-30T21:59:30.000Z",rxBytes:200,txBytes:300});
  assert.equal(result.totalBytes,500);
  assert.equal(result.providerReconciled,false);
  assert.ok(pool.calls.some(call=>call.sql.includes("pg_advisory_xact_lock")));
  await assert.rejects(store.record({gatewayId,sessionId:"session-a",sequence:1,capturedAt:"2026-12-30T21:59:30.000Z",rxBytes:200,txBytes:300}),
    error=>error.code==="N_INTERNET_GATEWAY_METER_REPLAY");
});

test("rejects invalid, stale, future and overflowing gateway snapshots", async () => {
  const store = createNInternetGatewayAgentStore(makePool(),{now:()=>now});
  const base = {gatewayId,sessionId:"session-a",sequence:1,capturedAt:"2026-12-30T21:59:30.000Z",rxBytes:1,txBytes:2};
  await assert.rejects(store.record({...base,rxBytes:-1}),/invalid/);
  await assert.rejects(store.record({...base,capturedAt:"2026-12-30T20:00:00.000Z"}),/invalid/);
  await assert.rejects(store.record({...base,capturedAt:"2026-12-30T22:01:00.000Z"}),/invalid/);
  await assert.rejects(store.record({...base,rxBytes:Number.MAX_SAFE_INTEGER,txBytes:1}),/invalid/);
});

test("requires a PostgreSQL pool and bounded freshness window", () => {
  assert.throws(()=>createNInternetGatewayAgentStore(null),/PostgreSQL pool/);
  assert.throws(()=>createNInternetGatewayAgentStore(makePool(),{maxAgeMs:100}),/between 1 and 15 minutes/);
});
