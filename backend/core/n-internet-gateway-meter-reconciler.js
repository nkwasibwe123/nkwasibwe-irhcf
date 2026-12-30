"use strict";

const MAX_BYTES = Number.MAX_SAFE_INTEGER;

function validId(value) {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value);
}

function safeBytes(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_BYTES;
}

function createNInternetGatewayMeterReconciler({ persistReconciliation, now = () => Date.now(), maxAgeMs = 5 * 60 * 1000 } = {}) {
  if (typeof persistReconciliation !== "function") throw new TypeError("A durable atomic reconciliation persistence callback is required.");
  if (typeof now !== "function" || !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1000) throw new TypeError("A valid clock and maxAgeMs are required.");

  async function reconcile({ gateway, provider } = {}) {
    if (!gateway || typeof gateway !== "object" || !provider || typeof provider !== "object") throw new TypeError("Gateway and provider meter snapshots are required.");
    const gatewayId = gateway.gatewayId;
    const providerId = String(provider.providerId || "").trim().toLowerCase();
    const sessionId = gateway.sessionId;
    const sequence = provider.sequence;
    const gatewaySequence = gateway.sequence;
    const capturedAt = provider.capturedAt;
    const gatewayCapturedAt = gateway.capturedAt;
    if (!validId(gatewayId) || !validId(providerId) || !validId(sessionId) ||
        !Number.isSafeInteger(sequence) || sequence < 1 ||
        !Number.isSafeInteger(gatewaySequence) || gatewaySequence < 1 ||
        !safeBytes(gateway.rxBytes) || !safeBytes(gateway.txBytes) ||
        !safeBytes(provider.consumedBytes) ||
        typeof capturedAt !== "string" || !Number.isFinite(Date.parse(capturedAt)) ||
        typeof gatewayCapturedAt !== "string" || !Number.isFinite(Date.parse(gatewayCapturedAt))) {
      throw new TypeError("Gateway/provider meter fields are invalid.");
    }
    const current = now();
    const providerAt = Date.parse(capturedAt);
    const gatewayAt = Date.parse(gatewayCapturedAt);
    if (!Number.isSafeInteger(current) || current < 0 || providerAt > current || gatewayAt > current ||
        current - providerAt > maxAgeMs || current - gatewayAt > maxAgeMs) {
      const error = new Error("Gateway/provider meter readings are stale or future-dated.");
      error.code = "N_INTERNET_METER_READING_NOT_FRESH";
      throw error;
    }
    const gatewayTotalBytes = gateway.rxBytes + gateway.txBytes;
    if (!Number.isSafeInteger(gatewayTotalBytes)) throw new RangeError("Gateway byte counter total exceeds the safe integer range.");
    if (provider.gatewayId !== gatewayId || provider.sessionId !== sessionId) {
      const error = new Error("Gateway and provider readings refer to different network sessions.");
      error.code = "N_INTERNET_METER_SESSION_MISMATCH";
      throw error;
    }
    if (gatewayTotalBytes !== provider.consumedBytes) {
      const error = new Error("Gateway and provider byte counters do not reconcile; quota must remain blocked.");
      error.code = "N_INTERNET_METER_RECONCILIATION_MISMATCH";
      error.details = { gatewayTotalBytes, providerConsumedBytes: provider.consumedBytes };
      throw error;
    }
    const record = Object.freeze({
      gatewayId, providerId, sessionId, providerSequence: sequence, gatewaySequence,
      capturedAt, gatewayCapturedAt, gatewayRxBytes: gateway.rxBytes, gatewayTxBytes: gateway.txBytes,
      gatewayTotalBytes, providerConsumedBytes: provider.consumedBytes, reconciled: true
    });
    const persisted = await persistReconciliation(record);
    if (persisted !== true) {
      const error = new Error("Reconciliation was already recorded or could not be durably claimed.");
      error.code = "N_INTERNET_METER_RECONCILIATION_REPLAY";
      throw error;
    }
    return Object.freeze({
      success: true, reconciliation: record, usageMeteringVerified: true,
      grantActivationEnabled: false, networkForwardingEnabled: false
    });
  }
  return Object.freeze({ reconcile });
}

module.exports = { createNInternetGatewayMeterReconciler, safeBytes, validId };
