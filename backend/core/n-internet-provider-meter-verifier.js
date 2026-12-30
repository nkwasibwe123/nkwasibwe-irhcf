"use strict";

const crypto = require("node:crypto");

const MAX_BYTES = Number.MAX_SAFE_INTEGER;
const DEFAULT_MAX_AGE_MS = 5 * 60 * 1000;
const DEFAULT_FUTURE_SKEW_MS = 30 * 1000;

function isSafeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_BYTES;
}

function canonicalSnapshot(snapshot) {
  return JSON.stringify({
    providerId: snapshot.providerId,
    sourceId: snapshot.sourceId,
    sequence: snapshot.sequence,
    capturedAt: snapshot.capturedAt,
    availableBytes: snapshot.availableBytes
  });
}

function createNInternetProviderMeterVerifier({
  providerId,
  signingSecret,
  claimSnapshot,
  now = () => Date.now(),
  maxAgeMs = DEFAULT_MAX_AGE_MS,
  futureSkewMs = DEFAULT_FUTURE_SKEW_MS
} = {}) {
  const expectedProviderId = String(providerId || "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(expectedProviderId)) {
    throw new TypeError("A valid providerId is required.");
  }
  if (typeof signingSecret !== "string" || signingSecret.length < 32) {
    throw new TypeError("A provider signing secret of at least 32 characters is required.");
  }
  if (typeof claimSnapshot !== "function") {
    throw new TypeError("An atomic durable claimSnapshot replay guard is required.");
  }
  if (typeof now !== "function" || !isSafeInteger(maxAgeMs) || maxAgeMs < 1 ||
      !isSafeInteger(futureSkewMs)) {
    throw new TypeError("A valid clock and non-negative time bounds are required.");
  }

  async function verify(snapshot, signature) {
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
      throw new TypeError("A provider capacity snapshot object is required.");
    }
    const normalized = {
      providerId: String(snapshot.providerId || "").trim().toLowerCase(),
      sourceId: String(snapshot.sourceId || "").trim(),
      sequence: snapshot.sequence,
      capturedAt: snapshot.capturedAt,
      availableBytes: snapshot.availableBytes
    };
    if (normalized.providerId !== expectedProviderId) {
      const error = new Error("Provider identity does not match this verifier.");
      error.code = "N_INTERNET_PROVIDER_ID_MISMATCH";
      throw error;
    }
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(normalized.sourceId) ||
        !Number.isSafeInteger(normalized.sequence) || normalized.sequence < 1 ||
        !isSafeInteger(normalized.availableBytes)) {
      throw new TypeError("Provider snapshot fields are invalid.");
    }
    if (typeof normalized.capturedAt !== "string") {
      throw new TypeError("capturedAt must be an ISO-8601 timestamp.");
    }
    const capturedAtMs = Date.parse(normalized.capturedAt);
    if (!Number.isFinite(capturedAtMs) || new Date(capturedAtMs).toISOString() !== normalized.capturedAt) {
      throw new TypeError("capturedAt must be a canonical UTC ISO-8601 timestamp.");
    }
    const currentTime = now();
    if (!Number.isSafeInteger(currentTime) || currentTime < 0) {
      throw new Error("Verifier clock is invalid.");
    }
    if (capturedAtMs > currentTime + futureSkewMs) {
      const error = new Error("Provider snapshot timestamp is in the future.");
      error.code = "N_INTERNET_PROVIDER_SNAPSHOT_FUTURE";
      throw error;
    }
    if (currentTime - capturedAtMs > maxAgeMs) {
      const error = new Error("Provider snapshot is stale.");
      error.code = "N_INTERNET_PROVIDER_SNAPSHOT_STALE";
      throw error;
    }
    if (typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) {
      const error = new Error("Provider snapshot signature is invalid.");
      error.code = "N_INTERNET_PROVIDER_SIGNATURE_INVALID";
      throw error;
    }
    const expected = crypto.createHmac("sha256", signingSecret)
      .update(canonicalSnapshot(normalized), "utf8").digest();
    const supplied = Buffer.from(signature, "hex");
    if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
      const error = new Error("Provider snapshot signature is invalid.");
      error.code = "N_INTERNET_PROVIDER_SIGNATURE_INVALID";
      throw error;
    }

    // This callback must perform a single atomic durable insert guarded by
    // provider/source/sequence uniqueness. Memory-only replay guards are not accepted.
    const claimed = await claimSnapshot({
      providerId: expectedProviderId,
      sourceId: normalized.sourceId,
      sequence: normalized.sequence,
      capturedAt: normalized.capturedAt
    });
    if (claimed !== true) {
      const error = new Error("Provider snapshot was already processed or could not be claimed.");
      error.code = "N_INTERNET_PROVIDER_SNAPSHOT_REPLAY";
      throw error;
    }

    return Object.freeze({
      providerId: expectedProviderId,
      capacitySourceId: expectedProviderId + ":" + normalized.sourceId + ":" + normalized.sequence,
      sequence: normalized.sequence,
      capturedAt: normalized.capturedAt,
      availableBytes: normalized.availableBytes,
      providerMeteringVerified: true,
      signatureVerified: true,
      replayGuardClaimed: true,
      grantsActivated: false,
      networkForwardingEnabled: false
    });
  }

  return Object.freeze({ verify });
}

module.exports = {
  DEFAULT_MAX_AGE_MS,
  DEFAULT_FUTURE_SKEW_MS,
  createNInternetProviderMeterVerifier
};
