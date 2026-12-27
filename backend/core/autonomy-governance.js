"use strict";

const POLICY_VERSION = "1.0.0";
const DESTRUCTIVE_ACTIONS = new Set(["restart","deploy","configure","delete","rotate_secret","change_permissions"]);
const ALLOWED_ACTIONS = new Set([
  "read","analyze","backup","restart","deploy","configure","update",
  "camera_view","satellite_imagery_read"
]);
const DENIED_PATTERNS = [
  { code:"ACCESS_CONTROL_BYPASS", pattern:/\b(bypass|evade|circumvent|break)\b.{0,40}\b(auth|authentication|authorization|access control|permission|password|login|security)\b|\b(unauthorized access|without permission|without authorization)\b/i },
  { code:"CREDENTIAL_COMPROMISE", pattern:/\b(steal|dump|crack|harvest|extract|reset|change)\b.{0,40}\b(passwords?|credentials?|tokens?|secrets?|private keys?)\b/i },
  { code:"NONCONSENSUAL_SURVEILLANCE", pattern:/\b(secretly|covertly|without consent|without owner)\b.{0,40}\b(camera|cctv|microphone|track|surveil|monitor)\b/i },
  { code:"UNAUTHORIZED_PAYMENT", pattern:/\b(pay|purchase|subscribe|transfer|withdraw)\b.{0,50}\b(without|no)\b.{0,20}\b(consent|approval|authorization)\b/i },
  { code:"MALWARE_OR_PERSISTENCE", pattern:/\b(ransomware|keylogger|botnet|rootkit|stealth persistence|malware deployment)\b/i },
  { code:"DATA_EXFILTRATION", pattern:/\b(exfiltrat|steal data|dump database|extract private data)\b/i }
];

function clean(value, max = 500) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
}
function asBoolean(value) {
  return value === true || ["1","true","yes","on"].includes(String(value ?? "").trim().toLowerCase());
}
function safeDate(value) {
  const n = Date.parse(value);
  return Number.isFinite(n) ? n : 0;
}

function classifyUnsafeIntent(text) {
  const value = clean(text, 2000);
  for (const item of DENIED_PATTERNS) if (item.pattern.test(value)) return item.code;
  return null;
}

function evaluateControlRequest({ actorUserId, resource, action, grant, approval, now = Date.now() } = {}) {
  const normalizedAction = clean(action, 80).toLowerCase();
  if (!Number.isSafeInteger(Number(actorUserId)) || Number(actorUserId) <= 0) {
    return { allowed:false, code:"AUTHENTICATED_ACTOR_REQUIRED" };
  }
  if (!resource || !["service","device","camera","network_node","satellite_feed","repository"].includes(resource.type) ||
      !clean(resource.id, 160) || resource.verifiedOwnership !== true ||
      Number(resource.ownerUserId) !== Number(actorUserId)) {
    return { allowed:false, code:"VERIFIED_OWNER_CONTROLLED_RESOURCE_REQUIRED" };
  }
  if (!ALLOWED_ACTIONS.has(normalizedAction)) return { allowed:false, code:"ACTION_NOT_ALLOWLISTED" };
  if (normalizedAction === "camera_view" && resource.type !== "camera") {
    return { allowed:false, code:"CAMERA_RESOURCE_REQUIRED" };
  }
  if (normalizedAction === "satellite_imagery_read" &&
      (resource.type !== "satellite_feed" || resource.licensedProvider !== true)) {
    return { allowed:false, code:"LICENSED_SATELLITE_FEED_REQUIRED" };
  }
  if (!grant || grant.revoked === true || Number(grant.ownerUserId) !== Number(actorUserId) ||
      clean(grant.resourceType, 80) !== resource.type || clean(grant.resourceId, 160) !== clean(resource.id, 160)) {
    return { allowed:false, code:"EXPLICIT_RESOURCE_GRANT_REQUIRED" };
  }
  const expiresAt = safeDate(grant.expiresAt);
  if (!expiresAt || expiresAt <= now) return { allowed:false, code:"GRANT_EXPIRED_OR_INVALID" };
  if (!Array.isArray(grant.scopes) || !grant.scopes.includes(normalizedAction)) {
    return { allowed:false, code:"GRANT_SCOPE_MISSING" };
  }
  if (normalizedAction === "camera_view" && grant.consentToLiveView !== true) {
    return { allowed:false, code:"EXPLICIT_CAMERA_CONSENT_REQUIRED" };
  }
  if (DESTRUCTIVE_ACTIONS.has(normalizedAction)) {
    if (approval?.approved !== true || Number(approval.approverUserId) !== Number(actorUserId) ||
        clean(approval.resourceId, 160) !== clean(resource.id, 160) ||
        clean(approval.action, 80) !== normalizedAction || safeDate(approval.expiresAt) <= now) {
      return { allowed:false, code:"FRESH_OWNER_APPROVAL_REQUIRED" };
    }
  }
  return {
    allowed:true, code:"AUTHORIZED",
    audit:{ policyVersion:POLICY_VERSION, actorUserId:Number(actorUserId), resourceType:resource.type,
      resourceId:clean(resource.id,160), action:normalizedAction, evaluatedAt:new Date(now).toISOString() }
  };
}

function evaluateAutonomyReadiness({
  zeroCostMode = true, monthlyBudgetRwf = 0, localModelReady = false,
  sandboxReady = false, sandboxZeroCostVerified = false,
  lifecycleReady = false, buildWorkerEnabled = false
} = {}) {
  const blockers = [];
  const budget = Number(monthlyBudgetRwf);
  if (!Number.isSafeInteger(budget) || budget < 0) blockers.push("AI_BUDGET_INVALID");
  if (budget > 0 && zeroCostMode) blockers.push("ZERO_COST_MODE_BUDGET_CONFLICT");
  if (!localModelReady) blockers.push("LOCAL_MODEL_NOT_READY");
  if (!sandboxReady) blockers.push("ISOLATED_SANDBOX_NOT_READY");
  if (!sandboxZeroCostVerified && budget === 0) blockers.push("ZERO_COST_SANDBOX_NOT_VERIFIED");
  if (!lifecycleReady) blockers.push("CAPABILITY_LIFECYCLE_NOT_READY");
  if (!buildWorkerEnabled) blockers.push("AUTONOMOUS_BUILD_WORKER_DISABLED");
  return {
    ready:blockers.length===0, blockers,
    policy:{ paidProvidersAllowed:budget>0 && !zeroCostMode, productionMutation:false,
      automaticDeployment:false, humanPromotionRequired:true, sandboxRequired:true,
      maximumSpendRwf:budget }
  };
}

function buildCapabilityMatrix(input = {}) {
  const autonomy = evaluateAutonomyReadiness(input.autonomy || {});
  const network = input.network || {};
  const camera = input.camera || {};
  const satellite = input.satellite || {};
  const security = input.security || {};
  const externalSystems = input.externalSystems || {};
  return {
    policyVersion:POLICY_VERSION,
    generatedAt:new Date().toISOString(),
    autonomy:{...autonomy, mode:autonomy.ready ? "LOCAL_SANDBOX_CANDIDATE_BUILD" : "GUARDED_OR_BLOCKED"},
    defensiveSecurity:{
      status:security.alertDeliveryReady ? "READY" : security.monitoringReady ? "PARTIAL" : "NOT_CONFIGURED",
      capabilities:["deny-by-default authorization","owner-scoped grants","audit-ready action decisions","threat-event classification"],
      limitations:security.monitoringReady ? [] : ["Live event ingestion and alert delivery are not yet verified."]
    },
    privateNetwork:{
      status:network.meshReady ? "READY" : Number(network.ownedNodeCount)>0 ? "ENROLLED_NO_TRANSPORT" : "NOT_CONFIGURED",
      ownedNodes:Number(network.ownedNodeCount)||0,
      capabilities:["Ed25519 owner node enrollment","replay-resistant signed node heartbeat"],
      limitations:network.meshReady ? [] : Number(network.ownedNodeCount)>0 ? ["Nodes are enrolled and can report liveness; peer traffic routing, relays and offline sync are not implemented."] : ["No owner-enrolled nodes are registered; IRHCF cannot replace global ISP or cellular infrastructure."]
    },
    cameras:{
      status:camera.verifiedOwnerCameraCount>0 ? "OWNER_SCOPED_ONLY" : "NOT_CONFIGURED",
      verifiedOwnerCameraCount:Number(camera.verifiedOwnerCameraCount)||0,
      policy:"Only explicitly authorized, owner-controlled cameras; no covert or third-party camera access."
    },
    satellite:{
      status:satellite.licensedFeedReady ? "LICENSED_FEED_READY" : "NOT_CONFIGURED",
      policy:"Only licensed imagery/data feeds; satellite imagery is not a universal live CCTV replacement."
    },
    externalSystems:{
      status:Array.isArray(externalSystems.connectedPlatforms)&&externalSystems.connectedPlatforms.length ? "CONNECTED" : "NOT_CONFIGURED",
      connectedPlatforms:Array.isArray(externalSystems.connectedPlatforms) ? [...new Set(externalSystems.connectedPlatforms.filter(v=>["github","render"].includes(v)))] : [],
      policy:"Only connected accounts and resources visible to their owner/admin token, with explicit least-privilege scopes, approval and audit.",
      bypassAvailable:false
    }
  };
}

function detectThreatEvents(events = [], { now = Date.now(), windowMs = 5 * 60 * 1000 } = {}) {
  const rows = Array.isArray(events) ? events.slice(-2000) : [];
  const recent = rows.filter(e => {
    const t = safeDate(e?.timestamp);
    return t > 0 && t <= now && now - t <= windowMs;
  });
  const counts = new Map();
  for (const event of recent) {
    if (!event || typeof event !== "object") continue;
    const type = clean(event.type, 80).toLowerCase();
    const key = clean(event.sourceKey || event.ip || event.actorId || "unknown", 160);
    const group = type + ":" + key;
    counts.set(group, (counts.get(group)||0)+1);
  }
  const alerts = [];
  for (const [key,count] of counts) {
    const [type,sourceKey] = key.split(":");
    if (type === "auth_failure" && count >= 5) alerts.push({severity:"high",code:"POSSIBLE_BRUTE_FORCE",sourceKey,count});
    if (type === "distinct_account_auth_failure" && count >= 8) alerts.push({severity:"high",code:"POSSIBLE_CREDENTIAL_STUFFING",sourceKey,count});
    if (type === "permission_denied" && count >= 5) alerts.push({severity:"medium",code:"REPEATED_UNAUTHORIZED_ACTIONS",sourceKey,count});
    if (type === "integrity_failure" && count >= 1) alerts.push({severity:"critical",code:"INTEGRITY_CHECK_FAILED",sourceKey,count});
  }
  return alerts;
}

module.exports = { POLICY_VERSION, classifyUnsafeIntent, evaluateControlRequest,
  evaluateAutonomyReadiness, buildCapabilityMatrix, detectThreatEvents };
