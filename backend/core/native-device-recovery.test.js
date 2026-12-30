"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { assessDeviceAccess, evaluateRecovery, buildRecoveryTransition } = require("./native-device-recovery");

test("rejects access when no device is bound", () => {
  assert.deepEqual(assessDeviceAccess({ presentedDeviceId: "phone-a", proofVerified: true }), {
    allowed: false, reason: "NO_DEVICE_BOUND", action: "ENROLLMENT_REQUIRED"
  });
});

test("requires active status, matching id, and verified proof", () => {
  const boundDevice = { id: "phone-a", status: "active" };
  assert.equal(assessDeviceAccess({ boundDevice, presentedDeviceId: "phone-b", proofVerified: true }).reason, "UNRECOGNIZED_DEVICE");
  assert.equal(assessDeviceAccess({ boundDevice, presentedDeviceId: "phone-a" }).reason, "DEVICE_PROOF_REQUIRED");
  assert.equal(assessDeviceAccess({ boundDevice, presentedDeviceId: "phone-a", proofVerified: true }).allowed, true);
});

test("blocks revoked or lost devices", () => {
  for (const status of ["revoked", "lost"]) {
    assert.equal(assessDeviceAccess({ boundDevice: { id: "phone-a", status }, presentedDeviceId: "phone-a", proofVerified: true }).allowed, false);
  }
});

test("recovery requires every independent proof and a replacement id", () => {
  const denied = evaluateRecovery({ identityVerified: true, recoverySecretVerified: true, cooldownElapsed: false, replacementDeviceId: "phone-b" });
  assert.equal(denied.approved, false);
  assert.deepEqual(denied.missingProofs, ["cooldownElapsed"]);
  assert.equal(evaluateRecovery({ identityVerified: true, recoverySecretVerified: true, cooldownElapsed: true, replacementDeviceId: "phone-b" }).approved, true);
});

test("approved recovery revokes old device before activating replacement", () => {
  const result = buildRecoveryTransition({
    currentDevice: { id: "phone-a", status: "lost" },
    replacementDeviceId: "phone-b",
    identityVerified: true,
    recoverySecretVerified: true,
    cooldownElapsed: true
  });
  assert.equal(result.approved, true);
  assert.equal(result.currentDevice.status, "revoked");
  assert.equal(result.nextDevice.status, "active");
  assert.deepEqual(result.actions, ["REVOKE_OLD_DEVICE", "ENROLL_REPLACEMENT_DEVICE", "AUDIT_RECOVERY"]);
});

test("does not allow replacing an active binding with the same device id", () => {
  const result = buildRecoveryTransition({
    currentDevice: { id: "phone-a", status: "active" },
    replacementDeviceId: "phone-a",
    identityVerified: true,
    recoverySecretVerified: true,
    cooldownElapsed: true
  });
  assert.equal(result.approved, false);
  assert.deepEqual(result.missingProofs, ["replacementMustBeDifferentDevice"]);
});
