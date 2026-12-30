"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  BYTES_PER_GB,
  DEFAULT_DAILY_TARGET_BYTES,
  createNInternetDailyQuotaPolicy
} = require("./n-internet-daily-quota-policy");

test("defaults to exactly 3 decimal GB per account per UTC day", () => {
  const policy = createNInternetDailyQuotaPolicy();
  const result = policy.plan({
    accountIds: ["account-a", "account-b"],
    date: "2026-12-30",
    providerMeteringVerified: true,
    availableBytes: 6 * BYTES_PER_GB
  });
  assert.equal(DEFAULT_DAILY_TARGET_BYTES, 3_000_000_000);
  assert.equal(result.dailyTargetGB, 3);
  assert.equal(result.state, "ALL_ACCOUNTS_FULL_TARGET_PLANNED");
  assert.deepEqual(result.allocations.map((item) => item.allocatedBytes), [
    3 * BYTES_PER_GB,
    3 * BYTES_PER_GB
  ]);
});

test("does not invent GB when provider metering is unverified", () => {
  const policy = createNInternetDailyQuotaPolicy();
  const result = policy.plan({
    accountIds: ["account-a"],
    date: "2026-12-30",
    providerMeteringVerified: false,
    availableBytes: 100 * BYTES_PER_GB
  });
  assert.equal(result.verifiedPoolBytes, 0);
  assert.equal(result.allocatedBytes, 0);
  assert.equal(result.allocations[0].state, "NO_VERIFIED_CAPACITY");
});

test("shares insufficient verified capacity fairly without promising 3 GB", () => {
  const policy = createNInternetDailyQuotaPolicy();
  const result = policy.plan({
    accountIds: ["account-a", "account-b", "account-c"],
    date: "2026-12-30",
    providerMeteringVerified: true,
    availableBytes: 3 * BYTES_PER_GB
  });
  assert.equal(result.state, "CAPACITY_BELOW_DAILY_TARGET");
  assert.equal(result.allocations[0].allocatedBytes, BYTES_PER_GB);
  assert.equal(result.allocations[1].allocatedBytes, BYTES_PER_GB);
  assert.equal(result.allocations[2].allocatedBytes, BYTES_PER_GB);
  assert.equal(result.allocatedBytes, 3 * BYTES_PER_GB);
});

test("never allocates more than the daily target per account", () => {
  const policy = createNInternetDailyQuotaPolicy();
  const result = policy.plan({
    accountIds: ["account-a", "account-b"],
    date: "2026-12-30",
    providerMeteringVerified: true,
    availableBytes: 100 * BYTES_PER_GB
  });
  assert.equal(result.allocatedBytes, 6 * BYTES_PER_GB);
  assert.equal(result.unallocatedBytes, 94 * BYTES_PER_GB);
});

test("no verified capacity produces zero allocation", () => {
  const policy = createNInternetDailyQuotaPolicy();
  const result = policy.plan({
    accountIds: ["account-a"],
    date: "2026-12-30",
    providerMeteringVerified: true,
    availableBytes: 0
  });
  assert.equal(result.state, "NO_VERIFIED_CAPACITY");
  assert.equal(result.allocations[0].allocatedBytes, 0);
});

test("rejects duplicate accounts case-insensitively", () => {
  const policy = createNInternetDailyQuotaPolicy();
  assert.throws(() => policy.plan({
    accountIds: ["Account-A", "account-a"],
    date: "2026-12-30",
    providerMeteringVerified: true,
    availableBytes: 10 * BYTES_PER_GB
  }), /Duplicate account IDs/);
});

test("validates date, provider verification flag, and byte counts", () => {
  const policy = createNInternetDailyQuotaPolicy();
  const base = {
    accountIds: ["account-a"],
    date: "2026-12-30",
    providerMeteringVerified: true,
    availableBytes: BYTES_PER_GB
  };
  assert.throws(() => policy.plan({ ...base, date: "2026-02-30" }), RangeError);
  assert.throws(() => policy.plan({ ...base, providerMeteringVerified: "true" }), TypeError);
  assert.throws(() => policy.plan({ ...base, availableBytes: -1 }), RangeError);
  assert.throws(() => createNInternetDailyQuotaPolicy({ dailyTargetBytes: 0 }), RangeError);
});
