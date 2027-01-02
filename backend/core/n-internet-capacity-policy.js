"use strict";

const BACKHAULS = new Set(["satellite", "fiber", "cellular", "fixed-wireless", "ethernet", "wifi"]);
const COST_CLASSES = new Set(["zero-cost", "paid", "unknown"]);
const MAX_BYTES = Number.MAX_SAFE_INTEGER;

function safeBytes(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_BYTES;
}

function createNInternetCapacityPolicy({ now = Date.now, maxProbeAgeMs = 90_000 } = {}) {
  if (typeof now !== "function") throw new TypeError("now must be a function.");
  if (!Number.isSafeInteger(maxProbeAgeMs) || maxProbeAgeMs < 1_000 || maxProbeAgeMs > 900_000) {
    throw new RangeError("maxProbeAgeMs must be between 1000 and 900000.");
  }

  function evaluate(uplinks, policy = {}) {
    if (!Array.isArray(uplinks)) throw new TypeError("uplinks must be an array.");
    if (!policy || typeof policy !== "object" || Array.isArray(policy)) throw new TypeError("policy must be an object.");

    const timestamp = Number(now());
    const seenAccounts = new Set();
    const reports = uplinks.map((uplink) => {
      const id = String(uplink?.id || "").trim();
      const backhaul = String(uplink?.backhaul || "").trim().toLowerCase();
      const costClass = String(uplink?.costClass || "unknown").trim().toLowerCase();
      const accountKey = String(uplink?.providerAccountKey || "").trim().toLowerCase();
      const probeAt = typeof uplink?.lastProbeAt === "number" ? uplink.lastProbeAt : Date.parse(String(uplink?.lastProbeAt || ""));
      const probeFresh = Number.isFinite(timestamp) && Number.isFinite(probeAt) &&
        probeAt <= timestamp && timestamp - probeAt <= maxProbeAgeMs;
      const approved = uplink?.ownerApproved === true;
      const online = uplink?.probeState === "online" && probeFresh;
      const paidAuthorized = costClass !== "paid" || (
        policy.allowPaidBackhaul === true &&
        policy.ownerConfirmedPaidUsage === true &&
        uplink?.ownerConfirmedPaidUsage === true
      );
      const measurementValid = uplink?.providerMeteringVerified === true &&
        accountKey.length >= 3 && accountKey.length <= 128 &&
        safeBytes(uplink?.providerRemainingBytes) &&
        safeBytes(uplink?.reservedBytes ?? 0) &&
        safeBytes(uplink?.maxAllocatableBytes ?? MAX_BYTES);
      const baseEligible = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id) &&
        BACKHAULS.has(backhaul) && COST_CLASSES.has(costClass) &&
        approved && uplink?.enabled === true && online && paidAuthorized && measurementValid;
      // Invalid/unapproved entries must not reserve an account key and block a
      // later valid entry. Normalize keys to avoid case-only double counting.
      const duplicateAccount = Boolean(baseEligible && seenAccounts.has(accountKey));
      if (baseEligible && !duplicateAccount) seenAccounts.add(accountKey);
      const eligible = baseEligible && !duplicateAccount;

      const remaining = measurementValid
        ? Math.max(0, uplink.providerRemainingBytes - (uplink.reservedBytes ?? 0))
        : 0;
      const allocatableBytes = eligible
        ? Math.min(remaining, uplink.maxAllocatableBytes ?? MAX_BYTES)
        : 0;
      return Object.freeze({
        id: id || null,
        backhaul: BACKHAULS.has(backhaul) ? backhaul : null,
        costClass: COST_CLASSES.has(costClass) ? costClass : "unknown",
        ownerApproved: approved,
        probeFresh,
        providerMeteringVerified: uplink?.providerMeteringVerified === true,
        duplicateProviderAccount: duplicateAccount,
        eligible,
        allocatableBytes,
        state: eligible ? "verified_capacity_available" :
          duplicateAccount ? "duplicate_provider_account_excluded" :
          !measurementValid ? "provider_metering_unverified" :
          !paidAuthorized ? "paid_usage_not_authorized" :
          !approved ? "owner_approval_required" :
          !online ? "uplink_probe_not_fresh" : "uplink_not_eligible"
      });
    });

    // Saturate rather than lose integer precision if many independent provider
    // balances exceed JavaScript's safe-integer range.
    const rawTotal = reports.reduce((sum, item) => sum + item.allocatableBytes, 0);
    const capacityOverflow = !Number.isSafeInteger(rawTotal);
    const totalAllocatableBytes = capacityOverflow ? MAX_BYTES : rawTotal;
    return Object.freeze({
      success: true,
      mode: totalAllocatableBytes > 0 ? "VERIFIED_CAPACITY_AVAILABLE" : "NO_VERIFIED_CAPACITY",
      totalAllocatableBytes,
      totalAllocatableGiB: Number((totalAllocatableBytes / (1024 ** 3)).toFixed(3)),
      capacityOverflow,
      reports,
      packetForwardingEnabled: false,
      dataPlaneVerified: false,
      note: "This is an accounting eligibility estimate only. It does not create internet capacity, reserve provider data, configure routes, or enable packet forwarding."
    });
  }

  return Object.freeze({ evaluate });
}

module.exports = { createNInternetCapacityPolicy, BACKHAULS, COST_CLASSES };
