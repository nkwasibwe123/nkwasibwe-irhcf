"use strict";

// Authorization boundary for IRHCF autonomous operations.
// This module deliberately supports only explicitly enrolled assets and
// short-lived, user-approved scopes. It never attempts credential discovery,
// privilege escalation, security-control bypass, or access to third-party assets.

const crypto = require("node:crypto");

const MAX_SCOPE_MS = 15 * 60 * 1000;
const ALLOWED_ACTIONS = new Set([
  "read_status",
  "read_logs",
  "restart_service",
  "deploy_approved_release",
  "update_config",
  "camera_view",
  "camera_record"
]);

const DENIED_ACTIONS = new Set([
  "credential_dump",
  "password_reset_without_owner",
  "disable_security",
  "bypass_authentication",
  "exploit_remote_system",
  "takeover_third_party_account",
  "scan_unenrolled_network"
]);

function normalizeId(value) {
  return String(value || "").trim();
}

function createApproval({ userId, assetId, actions, approvedAt = Date.now(), expiresAt } = {}) {
  const owner = normalizeId(userId);
  const asset = normalizeId(assetId);
  const now = Number(approvedAt);
  const expiry = Number(expiresAt);
  const permitted = [...new Set((Array.isArray(actions) ? actions : []).map(x => String(x).trim()))];

  if (!owner || !asset) throw new Error("An authenticated owner and enrolled asset are required.");
  if (!Number.isFinite(now) || !Number.isFinite(expiry) || expiry <= now || expiry - now > MAX_SCOPE_MS) {
    throw new Error("Approval must have a valid expiry no more than 15 minutes after approval.");
  }
  if (!permitted.length || permitted.some(action => !ALLOWED_ACTIONS.has(action) || DENIED_ACTIONS.has(action))) {
    throw new Error("Approval contains an unsupported or prohibited action.");
  }

  return Object.freeze({
    id: "approval_" + crypto.randomBytes(12).toString("hex"),
    userId: owner,
    assetId: asset,
    actions: Object.freeze(permitted),
    approvedAt: now,
    expiresAt: expiry
  });
}

function authorizeOperation({ approval, userId, assetId, action, now = Date.now(), enrolled = false, ownerAuthenticated = false } = {}) {
  const deny = (code, reason) => ({ allowed: false, code, reason });
  if (!ownerAuthenticated || !normalizeId(userId)) return deny("AUTHENTICATION_REQUIRED", "Authenticate the asset owner first.");
  if (!enrolled) return deny("ASSET_NOT_ENROLLED", "The target asset is not enrolled in this IRHCF workspace.");
  if (!approval || typeof approval !== "object") return deny("APPROVAL_REQUIRED", "A fresh explicit approval is required.");
  if (approval.userId !== normalizeId(userId) || approval.assetId !== normalizeId(assetId)) {
    return deny("APPROVAL_SCOPE_MISMATCH", "Approval does not cover this owner and asset.");
  }
  if (!Number.isFinite(Number(now)) || Number(now) < Number(approval.approvedAt) || Number(now) >= Number(approval.expiresAt)) {
    return deny("APPROVAL_EXPIRED", "Approval is not currently valid.");
  }
  if (DENIED_ACTIONS.has(action)) return deny("PROHIBITED_ACTION", "This operation is prohibited.");
  if (!ALLOWED_ACTIONS.has(action) || !Array.isArray(approval.actions) || !approval.actions.includes(action)) {
    return deny("ACTION_NOT_APPROVED", "The requested action is outside the approved scope.");
  }
  return { allowed: true, code: "AUTHORIZED", approvalId: approval.id, assetId: approval.assetId, action };
}

// Defensive signal scoring. Signals produce protective recommendations only;
// they never authorize retaliation, intrusion, or counter-hacking.
function assessSecuritySignals(signals = []) {
  const rules = [
    { key: "failed_logins", threshold: 5, severity: "high", response: "rate_limit_and_require_step_up_auth" },
    { key: "unknown_device", threshold: 1, severity: "medium", response: "deny_session_and_notify_owner" },
    { key: "token_reuse_anomaly", threshold: 1, severity: "high", response: "revoke_affected_session_and_rotate_token" },
    { key: "unexpected_admin_change", threshold: 1, severity: "critical", response: "freeze_privileged_changes_and_require_owner_review" },
    { key: "malware_indicator", threshold: 1, severity: "critical", response: "isolate_enrolled_endpoint_and_preserve_evidence" }
  ];
  const findings = [];
  for (const rule of rules) {
    const count = signals.filter(item => item && item.type === rule.key).length;
    if (count >= rule.threshold) findings.push({
      signal: rule.key,
      count,
      severity: rule.severity,
      response: rule.response
    });
  }
  return {
    detected: findings.length > 0,
    findings,
    policy: "defensive_only_no_counter_intrusion"
  };
}

module.exports = {
  MAX_SCOPE_MS,
  ALLOWED_ACTIONS,
  DENIED_ACTIONS,
  createApproval,
  authorizeOperation,
  assessSecuritySignals
};
