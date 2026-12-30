"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNInternetCapacityPolicy } = require("./n-internet-capacity-policy");

const NOW = 1_800_000_000_000;
const GiB = 1024 ** 3;

function uplink(overrides = {}) {
  return {
    id: "satellite-a",
    backhaul: "satellite",
    costClass: "zero-cost",
    providerAccountKey: "provider-account-001",
    ownerApproved: true,
    enabled: true,
    probeState: "online",
    lastProbeAt: NOW - 1_000,
    providerMeteringVerified: true,
    providerRemainingBytes: 20 * GiB,
    reservedBytes: 2 * GiB,
    maxAllocatableBytes: 10 * GiB,
    ...overrides
  };
}

test("only verified, approved, fresh and measured uplink data is allocatable", () => {
  const policy = createNInternetCapacityPolicy({ now: () => NOW });
  const result = policy.evaluate([uplink()]);
  assert.equal(result.mode, "VERIFIED_CAPACITY_AVAILABLE");
  assert.equal(result.totalAllocatableBytes, 10 * GiB);
  assert.equal(result.packetForwardingEnabled, false);
  assert.equal(result.dataPlaneVerified, false);
});

test("never invents GB when provider metering is absent or unverified", () => {
  const policy = createNInternetCapacityPolicy({ now: () => NOW });
  for (const input of [
    uplink({ providerMeteringVerified: false }),
    uplink({ providerRemainingBytes: undefined }),
    uplink({ providerAccountKey: "" })
  ]) {
    const result = policy.evaluate([input]);
    assert.equal(result.totalAllocatableBytes, 0);
    assert.equal(result.mode, "NO_VERIFIED_CAPACITY");
  }
});

test("paid uplink requires both policy permission and explicit owner confirmation", () => {
  const policy = createNInternetCapacityPolicy({ now: () => NOW });
  const paid = uplink({ costClass: "paid", ownerConfirmedPaidUsage: true });
  assert.equal(policy.evaluate([paid]).totalAllocatableBytes, 0);
  assert.equal(policy.evaluate([paid], {
    allowPaidBackhaul: true,
    ownerConfirmedPaidUsage: true
  }).totalAllocatableBytes, 10 * GiB);
});

test("duplicate provider accounts are not double-counted", () => {
  const policy = createNInternetCapacityPolicy({ now: () => NOW });
  const result = policy.evaluate([
    uplink(),
    uplink({ id: "fiber-b", providerAccountKey: "provider-account-001" })
  ]);
  assert.equal(result.totalAllocatableBytes, 10 * GiB);
  assert.equal(result.reports[1].state, "duplicate_provider_account_excluded");
});

test("stale probes, revoked approval, and exhausted balance allocate zero", () => {
  const policy = createNInternetCapacityPolicy({ now: () => NOW });
  const result = policy.evaluate([
    uplink({ lastProbeAt: NOW - 100_000 }),
    uplink({ id: "fiber-b", ownerApproved: false, providerAccountKey: "provider-account-002" }),
    uplink({ id: "cell-c", providerRemainingBytes: 1 * GiB, reservedBytes: 1 * GiB, providerAccountKey: "provider-account-003" })
  ]);
  assert.equal(result.totalAllocatableBytes, 0);
});

test("rejects invalid policy options and byte counters", () => {
  assert.throws(() => createNInternetCapacityPolicy({ maxProbeAgeMs: 10 }), RangeError);
  const policy = createNInternetCapacityPolicy({ now: () => NOW });
  assert.equal(policy.evaluate([uplink({ providerRemainingBytes: -1 })]).totalAllocatableBytes, 0);
});
