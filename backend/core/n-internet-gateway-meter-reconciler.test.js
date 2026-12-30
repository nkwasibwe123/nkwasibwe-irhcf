"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createNInternetGatewayMeterReconciler } = require("./n-internet-gateway-meter-reconciler");
const now = Date.parse("2026-12-30T22:00:00.000Z");
const gateway = { gatewayId:"gw-edge-01", sessionId:"session-001", sequence:8, capturedAt:"2026-12-30T21:59:30.000Z", rxBytes:6000, txBytes:4000 };
const provider = { providerId:"uplink-a", gatewayId:"gw-edge-01", sessionId:"session-001", sequence:12, capturedAt:"2026-12-30T21:59:30.000Z", consumedBytes:10000 };
function makeReconciler(persistReconciliation = async () => true) {
  return createNInternetGatewayMeterReconciler({ persistReconciliation, now:() => now, maxAgeMs:120000 });
}
test("exactly reconciled fresh counters persist without activating grants or forwarding", async () => {
  const records = [];
  const result = await makeReconciler(async record => { records.push(record); return true; }).reconcile({ gateway, provider });
  assert.equal(records.length,1); assert.equal(result.usageMeteringVerified,true);
  assert.equal(result.reconciliation.gatewayTotalBytes,10000);
  assert.equal(result.grantActivationEnabled,false); assert.equal(result.networkForwardingEnabled,false);
});
test("counter mismatch fails closed before persistence", async () => {
  let writes=0;
  await assert.rejects(makeReconciler(async () => { writes++; return true; }).reconcile({ gateway, provider:{...provider,consumedBytes:9999} }),
    error => error.code==="N_INTERNET_METER_RECONCILIATION_MISMATCH");
  assert.equal(writes,0);
});
test("session identity mismatch fails closed", async () => {
  await assert.rejects(makeReconciler().reconcile({gateway,provider:{...provider,sessionId:"other-session"}}),
    error => error.code==="N_INTERNET_METER_SESSION_MISMATCH");
});
test("stale readings and invalid counters are rejected", async () => {
  await assert.rejects(makeReconciler().reconcile({gateway,provider:{...provider,capturedAt:"2026-12-30T20:00:00.000Z"}}),
    error => error.code==="N_INTERNET_METER_READING_NOT_FRESH");
  await assert.rejects(makeReconciler().reconcile({gateway:{...gateway,rxBytes:-1},provider}),/fields are invalid/);
});
test("duplicate durable reconciliation claims are rejected", async () => {
  await assert.rejects(makeReconciler(async()=>false).reconcile({gateway,provider}),
    error => error.code==="N_INTERNET_METER_RECONCILIATION_REPLAY");
});
test("requires a durable persistence callback", () => {
  assert.throws(()=>createNInternetGatewayMeterReconciler({}),/durable atomic/);
});
