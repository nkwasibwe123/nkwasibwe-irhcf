"use strict";

const GATEWAY_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const ALLOWED_BACKHAULS = new Set(["ethernet", "wifi", "cellular", "satellite", "fiber", "fixed-wireless"]);
const ALLOWED_COST_CLASSES = new Set(["zero-cost", "paid", "unknown"]);

function asTimestamp(value) {
  const number = typeof value === "number" ? value : Date.parse(String(value || ""));
  return Number.isFinite(number) ? number : NaN;
}

function normalizeGateway(input, now, maxProbeAgeMs, allowPaidBackhaul) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const id = String(input.id || "").trim();
  const backhaul = String(input.backhaul || "").trim().toLowerCase();
  const costClass = String(input.costClass || "unknown").trim().toLowerCase();
  const lastProbeAt = asTimestamp(input.lastProbeAt);
  if (!GATEWAY_ID.test(id) || !ALLOWED_BACKHAULS.has(backhaul) || !ALLOWED_COST_CLASSES.has(costClass)) return null;
  const fresh = Number.isFinite(lastProbeAt) && lastProbeAt <= now && now - lastProbeAt <= maxProbeAgeMs;
  const approved = input.ownerApproved === true;
  const online = input.probeState === "online" && fresh;
  const paidAllowed = costClass === "zero-cost" || (costClass === "paid" && allowPaidBackhaul === true);
  return {
    id,
    backhaul,
    costClass,
    priority: Number.isSafeInteger(input.priority) ? Math.max(0, Math.min(1000, input.priority)) : 100,
    ownerApproved: approved,
    online,
    probeFresh: fresh,
    paidAllowed,
    eligible: approved && online && paidAllowed && input.enabled === true,
    lastProbeAt: Number.isFinite(lastProbeAt) ? new Date(lastProbeAt).toISOString() : null
  };
}

function createNInternetGatewayPolicy(options = {}) {
  const now = options.now || Date.now;
  const maxProbeAgeMs = options.maxProbeAgeMs === undefined ? 90_000 : Number(options.maxProbeAgeMs);
  if (!Number.isSafeInteger(maxProbeAgeMs) || maxProbeAgeMs < 1000 || maxProbeAgeMs > 15 * 60_000) {
    throw new RangeError("maxProbeAgeMs must be between 1000 and 900000.");
  }

  function evaluate(gateways, policy = {}) {
    if (!Array.isArray(gateways)) throw new TypeError("gateways must be an array.");
    if (!policy || typeof policy !== "object" || Array.isArray(policy)) throw new TypeError("policy must be an object.");
    const timestamp = Number(now());
    const allowPaidBackhaul = policy.allowPaidBackhaul === true && policy.ownerConfirmedPaidUsage === true;
    const normalized = gateways.map(item => normalizeGateway(item, timestamp, maxProbeAgeMs, allowPaidBackhaul)).filter(Boolean);
    const eligible = normalized.filter(item => item.eligible)
      .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
    const selected = eligible[0] || null;
    return Object.freeze({
      mode: selected ? "UPLINK_CANDIDATE_VERIFIED" : "LOCAL_ONLY",
      selectedGatewayId: selected?.id || null,
      forwardingMayBeEnabled: false,
      requiresSeparateDataPlaneVerification: true,
      eligibleGatewayIds: eligible.map(item => item.id),
      gateways: normalized.map(item => Object.freeze({ ...item })),
      reason: selected
        ? "An owner-approved gateway has a fresh successful probe. This is a route candidate only; packet forwarding is not enabled."
        : "No gateway satisfies approval, enablement, fresh probe, and cost policy. Keep public forwarding disabled."
    });
  }

  return Object.freeze({ evaluate });
}

module.exports = { createNInternetGatewayPolicy, ALLOWED_BACKHAULS, ALLOWED_COST_CLASSES };
