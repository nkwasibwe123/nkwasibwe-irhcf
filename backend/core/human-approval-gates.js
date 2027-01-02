"use strict";

/**
 * Deterministic human-approval gates for high-impact task classes.
 * This module describes required approvals; it never grants or records them.
 * A caller must supply a separately authenticated, task-scoped approval
 * record before any side-effecting executor is allowed to proceed.
 */

const APPROVAL_RULES = Object.freeze({
  financial: {
    action: "financial_action",
    label: "Money movement or financial commitment",
    reason: "Financial actions can move funds or create obligations."
  },
  external_publication: {
    action: "external_publication",
    label: "External publication or message delivery",
    reason: "Content would become visible or be delivered outside IRHCF."
  },
  destructive: {
    action: "destructive_data_change",
    label: "Destructive data change",
    reason: "The action may delete, overwrite, or irreversibly alter data."
  },
  production_change: {
    action: "production_deployment",
    label: "Production change or deployment",
    reason: "The action may affect live users or production infrastructure."
  },
  credential_access: {
    action: "credential_or_permission_change",
    label: "Credential or permission change",
    reason: "The action may expose credentials or expand access."
  },
  credential_or_access: {
    action: "credential_or_permission_change",
    label: "Credential or permission change",
    reason: "The action may expose credentials or expand access."
  }
});

function normalizeRiskFlags(value) {
  const input = Array.isArray(value) ? value : [];
  return [...new Set(input.map(item => String(item || "").trim().toLowerCase()).filter(Boolean))].slice(0, 30);
}

function buildApprovalRequirements(options = {}) {
  const riskFlags = normalizeRiskFlags(options.riskFlags);
  const approvals = riskFlags
    .map(flag => APPROVAL_RULES[flag])
    .filter(Boolean)
    .map(rule => ({
      action: rule.action,
      label: rule.label,
      reason: rule.reason,
      required: true,
      status: "required",
      approvalId: null
    }));

  return {
    required: approvals.length > 0,
    status: approvals.length ? "approval_required" : "not_required",
    approvals,
    executionAuthorized: false,
    policy: "An intent classification, plan, or approval requirement is not an approval. Only a separately authenticated, task-scoped approval can satisfy this gate."
  };
}

/**
 * Validate an approval supplied by a trusted server-side approval store.
 * Never accept client-provided booleans as proof. The caller must fetch the
 * record from its authenticated store and pass the exact task/user/action.
 */
function validateTaskApproval(record, expected = {}) {
  if (!record || typeof record !== "object") return { valid: false, reason: "approval_missing" };
  const exact = String(record.taskId || "") === String(expected.taskId || "") &&
    String(record.userId || "") === String(expected.userId || "") &&
    String(record.action || "") === String(expected.action || "");
  const approved = record.status === "approved" && record.revoked !== true;
  const unexpired = !record.expiresAt || Number(new Date(record.expiresAt)) > Date.now();
  const hasId = typeof record.id === "string" && record.id.length > 0;
  if (!exact || !approved || !unexpired || !hasId) {
    return { valid: false, reason: !exact ? "approval_scope_mismatch" : !approved ? "approval_not_active" : !unexpired ? "approval_expired" : "approval_id_missing" };
  }
  return { valid: true, approvalId: record.id, action: record.action };
}

function evaluateApprovalSet(requirements, records, expected = {}) {
  const required = Array.isArray(requirements?.approvals) ? requirements.approvals : [];
  const supplied = Array.isArray(records) ? records : [];
  const results = required.map(item => {
    const match = supplied.find(record => record?.action === item.action);
    const validation = validateTaskApproval(match, { ...expected, action: item.action });
    return { action: item.action, required: true, status: validation.valid ? "approved" : "approval_required", approvalId: validation.approvalId || null, reason: validation.reason || null };
  });
  const satisfied = results.every(item => item.status === "approved");
  return { satisfied, status: satisfied ? "approved" : "approval_required", approvals: results, executionAuthorized: false };
}

module.exports = { APPROVAL_RULES, normalizeRiskFlags, buildApprovalRequirements, validateTaskApproval, evaluateApprovalSet };
