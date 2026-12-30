"use strict";

const DEVICE_STATES = new Set(["pending", "active", "revoked", "lost"]);
const RECOVERY_PROOFS = Object.freeze(["identityVerified", "recoverySecretVerified", "cooldownElapsed"]);

function normalizeDevice(device) {
  if (!device || typeof device !== "object") throw new TypeError("A device record is required.");
  const id = String(device.id || "").trim();
  const status = String(device.status || "").trim().toLowerCase();
  if (!id || id.length > 128) throw new TypeError("Device id is invalid.");
  if (!DEVICE_STATES.has(status)) throw new TypeError("Device status is invalid.");
  return Object.freeze({ id, status, enrolledAt: device.enrolledAt || null });
}

function assessDeviceAccess({ boundDevice, presentedDeviceId, proofVerified = false } = {}) {
  if (!boundDevice) return Object.freeze({ allowed: false, reason: "NO_DEVICE_BOUND", action: "ENROLLMENT_REQUIRED" });
  const device = normalizeDevice(boundDevice);
  if (device.status !== "active") return Object.freeze({ allowed: false, reason: "DEVICE_NOT_ACTIVE", action: "RECOVERY_REQUIRED" });
  if (typeof presentedDeviceId !== "string" || presentedDeviceId !== device.id) {
    return Object.freeze({ allowed: false, reason: "UNRECOGNIZED_DEVICE", action: "RECOVERY_REQUIRED" });
  }
  if (proofVerified !== true) return Object.freeze({ allowed: false, reason: "DEVICE_PROOF_REQUIRED", action: "VERIFY_DEVICE_SIGNATURE" });
  return Object.freeze({ allowed: true, reason: "BOUND_DEVICE_VERIFIED", action: "ALLOW" });
}

function evaluateRecovery({ identityVerified = false, recoverySecretVerified = false, cooldownElapsed = false, replacementDeviceId } = {}) {
  const missingProofs = RECOVERY_PROOFS.filter(key => ({
    identityVerified, recoverySecretVerified, cooldownElapsed
  })[key] !== true);
  if (typeof replacementDeviceId !== "string" || !replacementDeviceId.trim() || replacementDeviceId.length > 128) {
    missingProofs.push("replacementDeviceId");
  }
  if (missingProofs.length) {
    return Object.freeze({ approved: false, missingProofs: Object.freeze(missingProofs), actions: Object.freeze(["KEEP_EXISTING_BINDING_UNCHANGED", "DO_NOT_ISSUE_REPLACEMENT"]) });
  }
  return Object.freeze({
    approved: true,
    missingProofs: Object.freeze([]),
    actions: Object.freeze(["REVOKE_OLD_DEVICE", "ENROLL_REPLACEMENT_DEVICE", "AUDIT_RECOVERY"])
  });
}

function buildRecoveryTransition({ currentDevice, replacementDeviceId, identityVerified, recoverySecretVerified, cooldownElapsed } = {}) {
  const current = normalizeDevice(currentDevice);
  const decision = evaluateRecovery({ identityVerified, recoverySecretVerified, cooldownElapsed, replacementDeviceId });
  if (!decision.approved) return Object.freeze({ ...decision, currentDevice: current, nextDevice: null });
  if (current.status !== "active" && current.status !== "lost") {
    return Object.freeze({ approved: false, missingProofs: Object.freeze(["currentDeviceMustBeActiveOrLost"]), actions: Object.freeze(["KEEP_EXISTING_BINDING_UNCHANGED"]), currentDevice: current, nextDevice: null });
  }
  if (replacementDeviceId === current.id) {
    return Object.freeze({ approved: false, missingProofs: Object.freeze(["replacementMustBeDifferentDevice"]), actions: Object.freeze(["KEEP_EXISTING_BINDING_UNCHANGED"]), currentDevice: current, nextDevice: null });
  }
  return Object.freeze({
    approved: true,
    missingProofs: Object.freeze([]),
    actions: Object.freeze(["REVOKE_OLD_DEVICE", "ENROLL_REPLACEMENT_DEVICE", "AUDIT_RECOVERY"]),
    currentDevice: Object.freeze({ ...current, status: "revoked" }),
    nextDevice: Object.freeze({ id: replacementDeviceId, status: "active" })
  });
}

module.exports = { assessDeviceAccess, evaluateRecovery, buildRecoveryTransition, DEVICE_STATES, RECOVERY_PROOFS };
