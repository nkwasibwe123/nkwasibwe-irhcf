"use strict";

function createNInternetProviderMeterQuotaBridge({ verifier, replayStore, quotaLedger } = {}) {
  if (!verifier || typeof verifier.verify !== "function") {
    throw new TypeError("A signed provider meter verifier is required.");
  }
  if (!replayStore || typeof replayStore.claimSnapshot !== "function") {
    throw new TypeError("A durable provider meter replay store is required.");
  }
  if (!quotaLedger || typeof quotaLedger.recordVerifiedDailyPlan !== "function") {
    throw new TypeError("The durable daily quota ledger is required.");
  }

  async function planDailyQuota({ snapshot, signature, accountIds, date } = {}) {
    const verified = await verifier.verify(snapshot, signature);
    if (!verified || verified.providerMeteringVerified !== true ||
        verified.signatureVerified !== true || verified.replayGuardClaimed !== true ||
        typeof verified.capacitySourceId !== "string" || !verified.capacitySourceId) {
      const error = new Error("Provider snapshot did not pass all verification gates.");
      error.code = "N_INTERNET_PROVIDER_METERING_UNVERIFIED";
      throw error;
    }
    const result = await quotaLedger.recordVerifiedDailyPlan({
      accountIds,
      date,
      providerMeteringVerified: true,
      availableBytes: verified.availableBytes,
      capacitySourceId: verified.capacitySourceId
    });
    return Object.freeze({
      success: true,
      providerId: verified.providerId,
      capacitySourceId: verified.capacitySourceId,
      quotaPlan: result,
      grantActivationEnabled: false,
      networkForwardingEnabled: false
    });
  }

  return Object.freeze({ planDailyQuota });
}

module.exports = { createNInternetProviderMeterQuotaBridge };
