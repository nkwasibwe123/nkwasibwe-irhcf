"use strict";

const BYTES_PER_GIB = 1024 ** 3;
const MAX_BYTES = Number.MAX_SAFE_INTEGER;
const DEFAULT_DAILY_TARGET_BYTES = 3 * BYTES_PER_GIB;

function isSafeByteCount(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_BYTES;
}

function validateUtcDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new TypeError("date must be a YYYY-MM-DD UTC calendar date.");
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new RangeError("date must be a valid UTC calendar date.");
  }
  return value;
}

function createNInternetDailyQuotaPolicy({
  dailyTargetBytes = DEFAULT_DAILY_TARGET_BYTES
} = {}) {
  if (!isSafeByteCount(dailyTargetBytes) || dailyTargetBytes < 1) {
    throw new RangeError("dailyTargetBytes must be a positive safe integer.");
  }

  function plan({ accountIds, date, providerMeteringVerified, availableBytes }) {
    if (!Array.isArray(accountIds)) throw new TypeError("accountIds must be an array.");
    const utcDate = validateUtcDate(date);
    if (typeof providerMeteringVerified !== "boolean") {
      throw new TypeError("providerMeteringVerified must be boolean.");
    }
    if (!isSafeByteCount(availableBytes)) {
      throw new RangeError("availableBytes must be a non-negative safe integer.");
    }

    const normalized = accountIds.map((value) => {
      if (typeof value !== "string" || !value.trim() || value.trim().length > 128) {
        throw new TypeError("Every account ID must be a non-empty string of at most 128 characters.");
      }
      return value.trim();
    });
    const seen = new Set();
    for (const id of normalized) {
      const key = id.toLowerCase();
      if (seen.has(key)) throw new Error("Duplicate account IDs are not allowed.");
      seen.add(key);
    }

    // Never plan grants against an unverified provider balance.
    const verifiedPoolBytes = providerMeteringVerified ? availableBytes : 0;
    const count = normalized.length;
    if (count === 0) {
      return Object.freeze({
        date: utcDate,
        dailyTargetBytes,
        dailyTargetGiB: Number((dailyTargetBytes / BYTES_PER_GIB).toFixed(3)),
        verifiedPoolBytes,
        allocatedBytes: 0,
        unallocatedBytes: verifiedPoolBytes,
        providerMeteringVerified,
        state: providerMeteringVerified ? "NO_ACCOUNTS" : "NO_VERIFIED_CAPACITY",
        allocations: Object.freeze([])
      });
    }

    // Equal-share allocation avoids giving the first account the entire pool.
    // Each account is capped at the daily target; excess remains unallocated.
    const fairShare = Math.min(dailyTargetBytes, Math.floor(verifiedPoolBytes / count));
    const allocations = normalized.map((accountId) => Object.freeze({
      accountId,
      date: utcDate,
      targetBytes: dailyTargetBytes,
      allocatedBytes: fairShare,
      allocatedGiB: Number((fairShare / BYTES_PER_GIB).toFixed(6)),
      state: fairShare >= dailyTargetBytes ? "FULL_DAILY_TARGET_PLANNED" :
        fairShare > 0 ? "PARTIAL_CAPACITY_ONLY" : "NO_VERIFIED_CAPACITY"
    }));
    const allocatedBytes = fairShare * count;
    const unallocatedBytes = verifiedPoolBytes - allocatedBytes;

    return Object.freeze({
      date: utcDate,
      dailyTargetBytes,
      dailyTargetGiB: Number((dailyTargetBytes / BYTES_PER_GIB).toFixed(3)),
      verifiedPoolBytes,
      allocatedBytes,
      unallocatedBytes,
      providerMeteringVerified,
      state: !providerMeteringVerified ? "NO_VERIFIED_CAPACITY" :
        fairShare >= dailyTargetBytes ? "ALL_ACCOUNTS_FULL_TARGET_PLANNED" :
        fairShare > 0 ? "CAPACITY_BELOW_DAILY_TARGET" : "NO_VERIFIED_CAPACITY",
      allocations: Object.freeze(allocations)
    });
  }

  return Object.freeze({ plan });
}

module.exports = {
  BYTES_PER_GIB,
  DEFAULT_DAILY_TARGET_BYTES,
  createNInternetDailyQuotaPolicy
};
