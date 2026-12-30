"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createNInternetGatewayMeterStore } = require("./n-internet-gateway-meter-store");
function fakePool(rows=[{gateway_id:"gw-edge-01"}]) {
  const calls=[];
  return {calls,async query(sql,params) {
    calls.push({sql,params});
    return sql.includes("INSERT INTO n_internet_gateway_meter_reconciliations")?{rows}:{rows:[]};
  }};
}
const record={gatewayId:"gw-edge-01",providerId:"uplink-a",sessionId:"session-001",providerSequence:12,gatewaySequence:8,
  capturedAt:"2026-12-30T21:59:30.000Z",gatewayCapturedAt:"2026-12-30T21:59:30.000Z",
  gatewayRxBytes:6000,gatewayTxBytes:4000,gatewayTotalBytes:10000,providerConsumedBytes:10000,reconciled:true};
test("creates durable unique reconciliation table and atomically claims records",async()=>{
  const pool=fakePool(); const store=createNInternetGatewayMeterStore(pool);
  assert.equal(await store.persistReconciliation(record),true);
  assert.match(pool.calls[0].sql,/PRIMARY KEY \(gateway_id, provider_id, session_id, provider_sequence\)/);
  assert.match(pool.calls[0].sql,/gateway_rx_bytes \+ gateway_tx_bytes = provider_consumed_bytes/);
  assert.match(pool.calls[1].sql,/ON CONFLICT .* DO NOTHING/);
  assert.equal(pool.calls[1].params[10],10000);
});
test("duplicate reconciliation records are rejected",async()=>{
  assert.equal(await createNInternetGatewayMeterStore(fakePool([])).persistReconciliation(record),false);
});
test("unreconciled records cannot be persisted",async()=>{
  const pool=fakePool();
  await assert.rejects(createNInternetGatewayMeterStore(pool).persistReconciliation({...record,providerConsumedBytes:10001}),/exactly reconciled/);
  assert.equal(pool.calls.length,0);
});
test("requires PostgreSQL query support",()=>assert.throws(()=>createNInternetGatewayMeterStore({}),/PostgreSQL-compatible pool/));
