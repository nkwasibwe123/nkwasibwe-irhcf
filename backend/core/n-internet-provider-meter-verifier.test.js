"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createNInternetProviderMeterVerifier } = require("./n-internet-provider-meter-verifier");

const secret = "test-provider-secret-with-at-least-32-characters";
const now = Date.parse("2026-12-30T20:00:00.000Z");

function snapshot(overrides = {}) {
  return {
    providerId: "example-uplink",
    sourceId: "account-001",
    sequence: 17,
    capturedAt: "2026-12-30T19:59:00.000Z",
    availableBytes: 9_000_000_000,
    ...overrides
  };
}

function sign(value, key = secret) {
  const canonical = JSON.stringify({
    providerId: String(value.providerId || "").trim().toLowerCase(),
    sourceId: String(value.sourceId || "").trim(),
    sequence: value.sequence,
    capturedAt: value.capturedAt,
    availableBytes: value.availableBytes
  });
  return crypto.createHmac("sha256", key).update(canonical, "utf8").digest("hex");
}

function verifier(claimSnapshot = async () => true, overrides = {}) {
  return createNInternetProviderMeterVerifier({
    providerId: "example-uplink",
    signingSecret: secret,
    claimSnapshot,
    now: () => now,
    ...overrides
  });
}

test("verifies signed provider balance snapshots and returns only a non-activating verified capacity record", async () => {
  const claims = [];
  const value = snapshot();
  const result = await verifier(async claim => { claims.push(claim); return true; })
    .verify(value, sign(value));
  assert.equal(result.providerMeteringVerified, true);
  assert.equal(result.availableBytes, 9_000_000_000);
  assert.equal(result.capacitySourceId, "example-uplink:account-001:17");
  assert.equal(result.grantsActivated, false);
  assert.equal(result.networkForwardingEnabled, false);
  assert.equal(claims.length, 1);
  assert.equal(claims[0].sequence, 17);
});

test("rejects invalid signatures before claiming the replay guard", async () => {
  let calls = 0;
  await assert.rejects(
    verifier(async () => { calls += 1; return true; }).verify(snapshot(), "0".repeat(64)),
    error => error.code === "N_INTERNET_PROVIDER_SIGNATURE_INVALID"
  );
  assert.equal(calls, 0);
});

test("rejects provider identity mismatch", async () => {
  const value = snapshot({ providerId: "other-provider" });
  await assert.rejects(
    verifier().verify(value, sign(value)),
    error => error.code === "N_INTERNET_PROVIDER_ID_MISMATCH"
  );
});

test("rejects stale and future-dated snapshots", async () => {
  const stale = snapshot({ capturedAt: "2026-12-30T19:00:00.000Z" });
  await assert.rejects(verifier().verify(stale, sign(stale)),
    error => error.code === "N_INTERNET_PROVIDER_SNAPSHOT_STALE");
  const future = snapshot({ capturedAt: "2026-12-30T20:01:00.000Z" });
  await assert.rejects(verifier().verify(future, sign(future)),
    error => error.code === "N_INTERNET_PROVIDER_SNAPSHOT_FUTURE");
});

test("rejects malformed capacity, sequence, and non-canonical timestamps", async () => {
  for (const value of [
    snapshot({ availableBytes: -1 }),
    snapshot({ availableBytes: Number.MAX_SAFE_INTEGER + 1 }),
    snapshot({ sequence: 0 }),
    snapshot({ capturedAt: "2026-12-30 19:59:00" })
  ]) {
    await assert.rejects(verifier().verify(value, sign(value)));
  }
});

test("rejects duplicate or unclaimable snapshots", async () => {
  const value = snapshot();
  await assert.rejects(
    verifier(async () => false).verify(value, sign(value)),
    error => error.code === "N_INTERNET_PROVIDER_SNAPSHOT_REPLAY"
  );
});

test("requires a durable replay-guard callback and strong provider secret", () => {
  assert.throws(() => createNInternetProviderMeterVerifier({
    providerId: "example-uplink", signingSecret: secret
  }), /atomic durable claimSnapshot/);
  assert.throws(() => createNInternetProviderMeterVerifier({
    providerId: "example-uplink", signingSecret: "short", claimSnapshot: async () => true
  }), /at least 32 characters/);
});

test("provider identity and snapshot metadata are strictly validated", async () => {
  assert.throws(() => createNInternetProviderMeterVerifier({
    providerId: "bad provider", signingSecret: secret, claimSnapshot: async () => true
  }), /valid providerId/);
  const value = snapshot({ sourceId: "bad source id" });
  await assert.rejects(verifier().verify(value, sign(value)));
});
