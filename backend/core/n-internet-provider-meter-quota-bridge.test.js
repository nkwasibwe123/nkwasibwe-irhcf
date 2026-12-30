"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNInternetProviderMeterQuotaBridge } = require("./n-internet-provider-meter-quota-bridge");

test("verified provider capacity flows into the durable daily quota ledger without activating grants", async () => {
  const calls = [];
  const bridge = createNInternetProviderMeterQuotaBridge({
    verifier: { verify: async () => ({
      providerId: "example-uplink",
      capacitySourceId: "example-uplink:meter-1:21",
      availableBytes: 8_000_000_000,
      providerMeteringVerified: true,
      signatureVerified: true,
      replayGuardClaimed: true
    }) },
    quotaLedger: { recordVerifiedDailyPlan: async input => {
      calls.push(input);
      return { created: true, state: "planned_full", allocatedBytes: 6_000_000_000 };
    } }
  });
  const result = await bridge.planDailyQuota({
    snapshot: { providerId: "example-uplink" },
    signature: "signature",
    accountIds: ["user-1", "user-2"],
    date: "2026-12-30"
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].providerMeteringVerified, true);
  assert.equal(calls[0].availableBytes, 8_000_000_000);
  assert.equal(calls[0].capacitySourceId, "example-uplink:meter-1:21");
  assert.equal(result.grantActivationEnabled, false);
  assert.equal(result.networkForwardingEnabled, false);
});

test("provider verification failure prevents quota ledger writes", async () => {
  let writes = 0;
  const bridge = createNInternetProviderMeterQuotaBridge({
    verifier: { verify: async () => { throw Object.assign(new Error("bad signature"), {
      code: "N_INTERNET_PROVIDER_SIGNATURE_INVALID"
    }); } },
    quotaLedger: { recordVerifiedDailyPlan: async () => { writes += 1; } }
  });
  await assert.rejects(bridge.planDailyQuota({
    snapshot: {}, signature: "bad", accountIds: ["user-1"], date: "2026-12-30"
  }), error => error.code === "N_INTERNET_PROVIDER_SIGNATURE_INVALID");
  assert.equal(writes, 0);
});

test("bridge refuses verifier results missing any trust gate", async () => {
  let writes = 0;
  const bridge = createNInternetProviderMeterQuotaBridge({
    verifier: { verify: async () => ({
      providerMeteringVerified: true,
      signatureVerified: true,
      replayGuardClaimed: false,
      capacitySourceId: "example-uplink:meter:1",
      availableBytes: 100
    }) },
    quotaLedger: { recordVerifiedDailyPlan: async () => { writes += 1; } }
  });
  await assert.rejects(bridge.planDailyQuota({
    snapshot: {}, signature: "sig", accountIds: ["user-1"], date: "2026-12-30"
  }), error => error.code === "N_INTERNET_PROVIDER_METERING_UNVERIFIED");
  assert.equal(writes, 0);
});

test("bridge requires a verifier and durable quota ledger", () => {
  assert.throws(() => createNInternetProviderMeterQuotaBridge({}), /verifier is required/);
  assert.throws(() => createNInternetProviderMeterQuotaBridge({
    verifier: { verify: async () => ({}) }
  }), /daily quota ledger is required/);
});
