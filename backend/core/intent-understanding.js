"use strict";

/**
 * Central Intelligence — deterministic intent understanding and planning.
 * This layer is deliberately provider-free: it must work offline, cannot
 * spend money, and never authorizes tools or external side effects.
 */

const { detectAgentLanguage } = require("./language-detection");

const INTENTS = Object.freeze([
  { type: "software_build", priority: 100, patterns: [/\b(build|create|make|develop)\s+(me\s+)?(a\s+)?(website|web app|web application|mobile app|application|software|platform|system)\b/i, /\b(nkorera|ubaka|kora|tunganya)\s+(website|urubuga|app|application|porogaramu|sisitemu)\b/i, /\b(website|urubuga|app)\s+yuzuye\b/i] },
  { type: "software_engineering", priority: 95, patterns: [/\b(debug|fix|repair|refactor|test|compile|deploy|program|code|api|backend|frontend|database|bug|error)\b/i, /\bkosora|gukemura ikibazo|ikosa rya code\b/i] },
  { type: "research", priority: 85, patterns: [/\b(research|investigate|find information|look up|search for|compare sources|fact check)\b/i, /\b(shakisha|sesengura amakuru|korera ubushakashatsi|gereranya amakuru)\b/i] },
  { type: "video", priority: 82, patterns: [/\b(create|make|generate|edit|produce|render)\s+(a\s+)?(?:(?:short|long|quick|brief|animated)\s+)?(video|film|clip|reel|shorts)\b/i, /\b(kora|nkora|remba|hindura)\s+(video|videwo|amashusho ya video)\b/i] },
  { type: "image", priority: 81, patterns: [/\b(create|make|generate|edit|design|draw)\s+(a\s+)?(image|photo|picture|logo|poster|thumbnail)\b/i, /\b(nkorera|kora|shushanya|hindura)\s+(ifoto|ishusho|logo|poster)\b/i] },
  { type: "audio", priority: 80, patterns: [/\b(create|make|generate|edit|record|compose)\s+(a\s+)?(audio|music|song|voice|sound|podcast)\b/i, /\b(kora|remba|hindura|curanga)\s+(indirimbo|amajwi|umuziki)\b/i] },
  { type: "content_creation", priority: 70, patterns: [/\b(write|draft|rewrite|summarize|translate|article|email|message|andika|sobanura|hindura mu)\b/i] },
  { type: "automation", priority: 65, patterns: [/\b(automate|schedule|monitor|remind|repeat every|send automatically|genzura buri)\b/i] },
  { type: "business", priority: 60, patterns: [/\b(business plan|market analysis|revenue model|customer research|ubucuruzi|umushinga w'ubucuruzi)\b/i] },
  { type: "planning", priority: 50, patterns: [/\b(plan|roadmap|steps|strategy|organize|schedule a project|tegura|gahunda)\b/i] }
]);

const HIGH_IMPACT = Object.freeze([
  { name: "financial", patterns: [/\b(pay|purchase|buy|transfer|refund|payout|send money|kwishyura|kohereza amafaranga|gura)\b/i] },
  { name: "external_publication", patterns: [/\b(publish|post publicly|send email|send message|upload publicly|tangaza|ohereza ubutumwa)\b/i] },
  { name: "destructive", patterns: [/\b(delete|remove permanently|drop database|overwrite|erase|gusiba burundu)\b/i] },
  { name: "production_change", patterns: [/\b(deploy to production|release|merge to main|production deploy)\b/i] },
  { name: "credential_or_access", patterns: [/\b(password|secret|api key|permission|grant access|credential|ijambo ry'ibanga)\b/i] }
]);

function cleanText(value) {
  return String(value ?? "").normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, 100000);
}

function detectSignals(text, definitions) {
  return definitions.filter(item => item.patterns.some(pattern => pattern.test(text))).map(item => item.name || item.type);
}

function understandIntent(input, options = {}) {
  const text = cleanText(input);
  if (!text) return {
    version: "2.0.0",
    language: "en",
    classification: { type: "unknown", confidence: 0, reason: "No task was provided." },
    entities: [], constraints: [], riskFlags: [], needsClarification: true,
    clarificationReason: "A non-empty request is required."
  };

  const language = detectAgentLanguage(text);
  const ranked = INTENTS.map(intent => ({
    ...intent,
    matches: intent.patterns.filter(pattern => pattern.test(text)).length
  })).filter(intent => intent.matches > 0)
    .sort((a, b) => b.priority - a.priority || b.matches - a.matches);
  const winner = ranked[0];
  const runnerUp = ranked[1] || null;
  // This is a deterministic rule-match score, not a statistically calibrated
  // probability. Keep it conservative and expose ambiguity rather than
  // presenting keyword matches as certainty.
  const winnerEvidence = winner ? Math.min(3, winner.matches) : 0;
  const runnerEvidence = runnerUp ? Math.min(3, runnerUp.matches) : 0;
  const priorityMargin = winner && runnerUp ? winner.priority - runnerUp.priority : winner ? winner.priority : 0;
  const ambiguity = Boolean(winner && runnerUp &&
    (priorityMargin <= 10 || (winnerEvidence === runnerEvidence && priorityMargin < 25)));
  const confidence = winner
    ? Math.max(0.35, Math.min(0.88,
        0.48 + winnerEvidence * 0.09 +
        Math.min(0.12, Math.max(0, priorityMargin) / 250) -
        (ambiguity ? 0.16 : 0)))
    : 0.35;
  const decision = !winner ? "general" : ambiguity || confidence < 0.62 ? "abstain" : "route";
  const riskFlags = detectSignals(text, HIGH_IMPACT);
  const constraints = [];
  if (/\b(urgent|asap|today|by today|nonaha|vuba)\b/i.test(text)) constraints.push("time_sensitive");
  if (/\b(private|confidential|sensitive|ibanga|bwite)\b/i.test(text)) constraints.push("privacy_sensitive");
  if (/\b(no cost|free|zero cost|ubuntu|nta mafaranga|kubuntu)\b/i.test(text)) constraints.push("zero_cost");
  if (/\b(offline|without internet|nta internet)\b/i.test(text)) constraints.push("offline_required");

  const ambiguous = !winner || (ranked.length > 1 && ranked[0].priority === ranked[1].priority);
  const needsClarification = Boolean(options.requireClarificationForAmbiguous && ambiguous);
  return {
    version: "2.0.0",
    language,
    classification: winner ? {
      type: winner.type,
      confidence,
      confidenceKind: "heuristic_score_not_probability",
      decision,
      ambiguity,
      evidenceCount: winner.matches,
      competingIntent: runnerUp ? runnerUp.type : null,
      reason: "Matched " + winner.matches + " intent signal(s) using deterministic multilingual rules; score is not a calibrated probability."
    } : {
      type: "general",
      confidence: 0.35,
      confidenceKind: "heuristic_score_not_probability",
      decision: "general",
      ambiguity: false,
      evidenceCount: 0,
      competingIntent: null,
      reason: "No specialized intent was sufficiently supported; preserve the request as general conversation."
    },
    entities: [],
    constraints,
    riskFlags,
    needsClarification: needsClarification || decision === "abstain",
    clarificationReason: needsClarification
      ? "The request contains no sufficiently clear primary intent."
      : decision === "abstain"
        ? "Intent signals are too weak or competing; do not automatically route to a specialized executor."
        : null,
    alternatives: ranked.slice(1, 4).map(item => ({ type: item.type, score: item.priority }))
  };
}

function buildDependencyPlan({ classification = {}, capabilities = [], plan = [], riskFlags = [] } = {}) {
  const steps = Array.isArray(plan) ? plan : [];
  const caps = Array.isArray(capabilities) ? [...new Set(capabilities.map(value => String(value || "").trim().toLowerCase()).filter(Boolean))] : [];
  const risks = Array.isArray(riskFlags) ? [...new Set(riskFlags.map(value => String(value || "").trim().toLowerCase()).filter(Boolean))] : [];
  const approvalCapabilities = new Set([
    "account_control", "payment_processing", "financial_actions",
    "deployment", "production_deployment", "external_publication",
    "delete_data", "destructive_actions", "credential_management"
  ]);
  const requiresHumanApproval = risks.length > 0 || caps.some(capability => approvalCapabilities.has(capability));
  const stageOf = step => {
    const value = (String(step?.name || "") + " " + String(step?.action || "")).toLowerCase();
    if (/deliver|return result/.test(value)) return "deliver";
    if (/verify|verification|review/.test(value)) return "verify";
    if (/repair|diagnos/.test(value)) return "repair";
    if (/test|quality check/.test(value)) return "test";
    if (/research|source|investigat/.test(value)) return "research";
    if (/build|implement|code|develop/.test(value)) return "build";
    if (/create|generate|render|produce/.test(value)) return "create";
    if (/authorized action|publish|payment|transfer|delete|deploy|send|grant access/.test(value)) return "side_effect";
    if (/plan|design|architect/.test(value)) return "plan";
    return "prepare";
  };
  const stageCapabilities = {
    prepare: ["requirements_analysis"],
    plan: ["task_decomposition", "planning"],
    research: ["web_research", "source_evaluation"],
    build: ["code_generation", "software_architecture"],
    create: ["media_generation", "content_generation"],
    side_effect: ["task_execution", "authorization"],
    test: ["testing"],
    repair: ["debugging", "code_generation"],
    verify: ["verification", "independent_review"],
    deliver: ["response_generation"]
  };
  const staged = steps.map((step, index) => ({
    step,
    index,
    stage: stageOf(step),
    name: String(step?.name || "Step " + (index + 1)),
    action: String(step?.action || "")
  }));
  const lastByStage = new Map();
  const nodes = staged.map(({ step, index, stage, name, action }) => {
    const previous = index ? staged[index - 1] : null;
    let dependencyIndexes = [];
    if (stage === "prepare") dependencyIndexes = [];
    else if (stage === "plan") dependencyIndexes = staged.filter(item => item.index < index && item.stage === "prepare").map(item => item.index);
    else if (stage === "research" || stage === "build" || stage === "create" || stage === "side_effect") {
      dependencyIndexes = staged.filter(item => item.index < index && (item.stage === "plan" || (stage !== "research" && item.stage === "research"))).map(item => item.index);
      if (!dependencyIndexes.length && previous) dependencyIndexes = [previous.index];
    } else if (stage === "test") {
      dependencyIndexes = staged.filter(item => item.index < index && ["research", "build", "create", "side_effect"].includes(item.stage)).map(item => item.index);
      if (!dependencyIndexes.length && previous) dependencyIndexes = [previous.index];
    } else if (stage === "repair") {
      dependencyIndexes = staged.filter(item => item.index < index && item.stage === "test").map(item => item.index);
      if (!dependencyIndexes.length && previous) dependencyIndexes = [previous.index];
    } else if (stage === "verify") {
      dependencyIndexes = staged.filter(item => item.index < index && ["test", "repair", "side_effect"].includes(item.stage)).map(item => item.index);
      if (!dependencyIndexes.length && previous) dependencyIndexes = [previous.index];
    } else if (stage === "deliver") {
      dependencyIndexes = staged.filter(item => item.index < index && item.stage === "verify").map(item => item.index);
      if (!dependencyIndexes.length && previous) dependencyIndexes = [previous.index];
    } else if (previous) dependencyIndexes = [previous.index];

    const stepText = (name + " " + action).toLowerCase();
    const sideEffecting = stage === "side_effect" || /publish|payment|transfer|delete|deploy|send|grant access|external action/.test(stepText);
    const approvalRequired = sideEffecting && requiresHumanApproval;
    const requiredCapabilities = [...new Set(stageCapabilities[stage] || [])];
    const availableCapabilities = requiredCapabilities.filter(capability => caps.includes(capability));
    const missingCapabilities = requiredCapabilities.filter(capability => !caps.includes(capability));
    return {
      id: "step-" + (index + 1),
      order: index + 1,
      stage,
      name,
      action,
      status: "planned",
      dependsOn: dependencyIndexes.map(dependencyIndex => "step-" + (dependencyIndex + 1)),
      requiredCapabilities,
      availableCapabilities,
      missingCapabilities,
      capabilityReady: missingCapabilities.length === 0,
      successCriteria: [
        "The step's stated objective is satisfied.",
        "Its output is present and structurally valid."
      ],
      verification: {
        required: true,
        independent: true,
        evidenceRequired: true
      },
      execution: {
        sideEffecting,
        requiresHumanApproval: approvalRequired,
        idempotencyRequiredBeforeRetry: sideEffecting,
        retry: { maxAttempts: sideEffecting ? 1 : 2, backoff: "bounded_exponential" }
      },
      onFailure: sideEffecting ? "stop_and_request_owner_review" : "stop_then_diagnose_and_retry_if_safe"
    };
  });
  const levels = [];
  const depthById = new Map();
  for (const node of nodes) {
    const depth = node.dependsOn.length
      ? Math.max(...node.dependsOn.map(id => depthById.get(id) || 0)) + 1
      : 0;
    depthById.set(node.id, depth);
    if (!levels[depth]) levels[depth] = [];
    levels[depth].push(node.id);
  }
  const criticalPath = [];
  const remaining = new Map(nodes.map(node => [node.id, node]));
  while (remaining.size) {
    const ready = [...remaining.values()].filter(node => node.dependsOn.every(id => !remaining.has(id)));
    if (!ready.length) throw new Error("Dependency plan contains a cycle or unknown dependency.");
    const next = ready[0];
    criticalPath.push(next.id);
    remaining.delete(next.id);
  }
  return {
    version: "2.1.0",
    strategy: "dependency_graph",
    intent: String(classification.type || "general"),
    nodes,
    criticalPath,
    parallelGroups: levels.filter(Boolean),
    policy: {
      authorizeExternalActionsSeparately: true,
      requireIndependentVerification: true,
      requireHumanApprovalForHighImpact: true,
      requireEvidenceForCompletion: true,
      stopOnUnverifiedSideEffects: true,
      paidProviderFallbackAllowed: false
    }
  };
}

module.exports = { INTENTS, understandIntent, buildDependencyPlan };
