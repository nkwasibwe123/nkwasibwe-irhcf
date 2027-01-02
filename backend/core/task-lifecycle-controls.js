"use strict";

const crypto = require("crypto");

const DEFAULT_MAX_EXECUTION_MS = 30 * 60 * 1000;
const HARD_MAX_EXECUTION_MS = 24 * 60 * 60 * 1000;

function createRequestFingerprint({ userId, sessionId = null, task }) {
  const canonical = JSON.stringify({
    userId: String(userId || ""),
    sessionId: sessionId == null ? null : String(sessionId),
    task: String(task || "").normalize("NFKC").replace(/\s+/g, " ").trim()
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function normalizeExecutionDeadline(options = {}, now = Date.now()) {
  const explicit = options.deadlineAt ? new Date(options.deadlineAt).getTime() : NaN;
  if (Number.isFinite(explicit)) {
    return {
      deadlineAt: new Date(explicit).toISOString(),
      timeoutMs: Math.max(0, explicit - now),
      source: "explicit_deadline",
      expired: explicit <= now
    };
  }
  const requested = Number(options.executionTimeoutMs);
  if (Number.isFinite(requested) && requested > 0) {
    const timeoutMs = Math.min(HARD_MAX_EXECUTION_MS, Math.max(1000, Math.trunc(requested)));
    return { deadlineAt: new Date(now + timeoutMs).toISOString(), timeoutMs, source: "bounded_execution_timeout", expired: false };
  }
  return {
    deadlineAt: null,
    timeoutMs: null,
    source: "not_configured",
    expired: false,
    defaultMaximumMs: DEFAULT_MAX_EXECUTION_MS
  };
}

function createAuditEvent({ eventType, taskId = null, userId = null, actorType = "system", outcome = "recorded", details = {}, occurredAt = new Date().toISOString() } = {}) {
  const safeDetails = {};
  for (const [key, value] of Object.entries(details && typeof details === "object" ? details : {})) {
    if (/token|secret|password|credential|authorization|cookie|api.?key/i.test(key)) continue;
    if (["string", "number", "boolean"].includes(typeof value) || value === null) {
      safeDetails[String(key).slice(0, 80)] = typeof value === "string" ? value.slice(0, 500) : value;
    }
  }
  return {
    schemaVersion: 1,
    eventType: String(eventType || "task.lifecycle").slice(0, 120),
    taskId: taskId == null ? null : String(taskId).slice(0, 128),
    userId: userId == null ? null : String(userId).slice(0, 128),
    actorType: ["user", "agent", "worker", "system", "provider"].includes(actorType) ? actorType : "system",
    outcome: String(outcome || "recorded").slice(0, 80),
    occurredAt: Number.isFinite(new Date(occurredAt).getTime()) ? new Date(occurredAt).toISOString() : new Date().toISOString(),
    details: safeDetails
  };
}

module.exports = {
  DEFAULT_MAX_EXECUTION_MS,
  HARD_MAX_EXECUTION_MS,
  createRequestFingerprint,
  normalizeExecutionDeadline,
  createAuditEvent
};
