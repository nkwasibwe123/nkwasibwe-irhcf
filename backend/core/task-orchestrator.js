"use strict";

const { evaluateCapabilities } = require("./capability-engine");
const { routeTask } = require("./agent-router");
const { buildAgentTeam } = require("../agents/agent-teams");

/*
 * ============================================================
 * NKWASIBWE IRHCF
 * TASK ORCHESTRATION ENGINE
 * ============================================================
 *
 * Purpose:
 * - Understand the user's task
 * - Classify the task
 * - Detect required capabilities
 * - Build a safe initial execution plan
 * - Describe verification requirements
 *
 * IMPORTANT:
 * This module does NOT execute tools.
 * It does NOT call an AI provider.
 * It does NOT access the database.
 *
 * It is intentionally dependency-free so that the backend
 * can boot even when external AI providers are unavailable.
 * ============================================================
 */

const ENGINE_NAME =
  "Nkwasibwe Task Orchestration Engine";

const ENGINE_VERSION =
  "1.1.0";

/* ============================================================
 * NORMALIZATION
 * ============================================================
 */

function normalizeText(value) {
  if (value === null || value === undefined) {
    return "";
  }

  return String(value)
    .replace(/\s+/g, " ")
    .trim();
}

function lowerText(value) {
  return normalizeText(value).toLowerCase();
}

/* ============================================================
 * KEYWORD MATCHING
 * ============================================================
 */

function containsAny(text, keywords) {
  const normalized = lowerText(text);

  return keywords.some(
    (keyword) =>
      normalized.includes(
        String(keyword).toLowerCase()
      )
  );
}

/* ============================================================
 * TASK CLASSIFICATION
 * ============================================================
 */

function classifyTask(task) {
  const { understandIntent } = require("./intent-understanding");
  const understood = understandIntent(task);
  if (understood && understood.classification &&
      understood.classification.decision === "route" &&
      understood.classification.confidence >= 0.62 &&
      understood.classification.type !== "general") {
    return understood.classification;
  }
  const text = lowerText(task);

  if (!text) {
    return {
      type: "unknown",
      confidence: 0,
      reason: "No task was provided."
    };
  }

  // Only explicit build/create requests should enter the long-running
  // software-build path. Merely asking what a website is must stay a
  // normal conversation rather than creating a background project.
  if (
    containsAny(text, [
      "build a website",
      "build website",
      "create a website",
      "create website",
      "make a website",
      "make website",
      "develop a website",
      "develop website",
      "build a web app",
      "create a web app",
      "make a web app",
      "develop a web app",
      "build a web application",
      "create a web application",
      "develop a web application",
      "build an e-commerce storefront",
      "create an e-commerce storefront",
      "build an ecommerce storefront",
      "create an ecommerce storefront",
      "build an online store",
      "create an online store",
      "build a storefront",
      "create a storefront",
      "build me a website",
      "create me a website",
      "make me a website",
      "nkorera website",
      "kora website",
      "website yuzuye",
      "ubaka website",
      "nkorera urubuga",
      "ubaka urubuga",
      "kora urubuga",
      "tunganya urubuga"
    ])
  ) {
    return {
      type: "software_build",
      confidence: 0.95,
      reason:
        "The request appears to involve building or modifying a website or web application."
    };
  }

  if (
    containsAny(text, [
      "code",
      "program",
      "javascript",
      "typescript",
      "python",
      "node.js",
      "nodejs",
      "api",
      "backend",
      "frontend",
      "database",
      "bug",
      "error",
      "fix this",
      "debug"
    ])
  ) {
    return {
      type: "software_engineering",
      confidence: 0.93,
      reason:
        "The request appears to involve software engineering or debugging."
    };
  }

  if (
    containsAny(text, [
      "research",
      "research this",
      "find information",
      "search",
      "look up",
      "amakuru",
      "shakisha",
      "sesengura amakuru"
    ])
  ) {
    return {
      type: "research",
      confidence: 0.92,
      reason:
        "The request appears to require information discovery or research."
    };
  }

  if (
    containsAny(text, [
      "write",
      "rewrite",
      "draft",
      "article",
      "blog",
      "post",
      "caption",
      "email",
      "message",
      "andika",
      "wandikire"
    ])
  ) {
    return {
      type: "content_creation",
      confidence: 0.91,
      reason:
        "The request appears to involve generating or transforming written content."
    };
  }

  if (containsAny(text, [
    "video", "film", "movie", "clip", "reel", "shorts", "videwo", "amashusho"
  ])) {
    return {
      type: "video",
      confidence: 0.94,
      reason: "The request requires video creation, editing, or production."
    };
  }

  if (containsAny(text, [
    "image", "photo", "picture", "logo", "poster", "thumbnail", "illustration",
    "ifoto", "ishusho"
  ])) {
    return {
      type: "image",
      confidence: 0.93,
      reason: "The request requires image creation or image editing."
    };
  }

  if (containsAny(text, [
    "music", "song", "audio", "voice", "sound", "podcast", "indirimbo", "amajwi"
  ])) {
    return {
      type: "audio",
      confidence: 0.92,
      reason: "The request requires music, audio, or voice processing."
    };
  }

  if (containsAny(text, [
    "find links", "check this link", "verify link", "links to", "url", "link",
    "shakisha link", "reba iyi link"
  ])) {
    return {
      type: "link_research",
      confidence: 0.90,
      reason: "The request requires finding or validating web links."
    };
  }

  if (containsAny(text, [
    "file", "document", "pdf", "spreadsheet", "upload file", "download file",
    "dosiye", "inyandiko"
  ])) {
    return {
      type: "file_operations",
      confidence: 0.89,
      reason: "The request requires document or file operations."
    };
  }

  if (containsAny(text, [
    "image editing", "edit image", "edit photo", "edit video", "video editing",
    "audio editing", "music production"
  ])) {
    return {
      type: "media",
      confidence: 0.90,
      reason: "The request appears to involve media creation or transformation."
    };
  }

  if (
    containsAny(text, [
      "account",
      "my account",
      "login",
      "post for me",
      "send for me",
      "upload for me",
      "publish for me",
      "mu mwanya wanjye",
      "konti yanjye"
    ])
  ) {
    return {
      type: "account_automation",
      confidence: 0.94,
      reason:
        "The request appears to require an authorized action on an external user account."
    };
  }

  if (
    containsAny(text, [
      "meeting",
      "online meeting",
      "google meet",
      "join the meeting",
      "attend the meeting",
      "inama online",
      "jya mu nama"
    ])
  ) {
    return {
      type: "meeting",
      confidence: 0.95,
      reason:
        "The request appears to require meeting participation using voice and external communication."
    };
  }

  if (
    containsAny(text, [
      "start this project",
      "build this project",
      "make this project",
      "turn this idea into",
      "project",
      "igitekerezo",
      "tangira gukora"
    ])
  ) {
    return {
      type: "project_autopilot",
      confidence: 0.88,
      reason:
        "The request appears to require an end-to-end project lifecycle."
    };
  }

  if (
    containsAny(text, [
      "schedule",
      "every day",
      "every week",
      "daily",
      "weekly",
      "monitor",
      "continuously",
      "24/7",
      "remind me",
      "automatic"
    ])
  ) {
    return {
      type: "automation",
      confidence: 0.90,
      reason:
        "The request appears to require scheduling, monitoring, or recurring execution."
    };
  }

  if (
    containsAny(text, [
      "business",
      "company",
      "product",
      "sell",
      "marketing",
      "sales",
      "customer",
      "market",
      "revenue"
    ])
  ) {
    return {
      type: "business",
      confidence: 0.86,
      reason:
        "The request appears to involve business, product, marketing, or sales activity."
    };
  }

  if (
    containsAny(text, [
      "plan",
      "steps",
      "strategy",
      "how do i",
      "how can i",
      "help me",
      "ntegura",
      "tegurira"
    ])
  ) {
    return {
      type: "planning",
      confidence: 0.80,
      reason:
        "The request appears to primarily require planning or structured guidance."
    };
  }

  return {
    type: "general",
    confidence: 0.60,
    reason:
      "The request does not match a specialized task category."
  };
}

/* ============================================================
 * CAPABILITY DETECTION
 * ============================================================
 */

function detectCapabilities(task, classification) {
  const capabilities = [];

  const text = lowerText(task);

  function add(name) {
    if (!capabilities.includes(name)) {
      capabilities.push(name);
    }
  }

  switch (classification.type) {
    case "software_build":
      add("requirements_analysis");
      add("software_architecture");
      add("code_generation");
      add("testing");
      add("verification");
      break;

    case "software_engineering":
      add("code_analysis");
      add("debugging");
      add("code_generation");
      add("testing");
      add("verification");
      break;

    case "research":
      add("web_research");
      add("source_evaluation");
      add("information_synthesis");
      break;

    case "content_creation":
      add("content_generation");
      add("editing");
      add("quality_review");
      break;

    case "media":
    case "image":
    case "video":
    case "audio":
      add("media_generation");
      add("media_processing");
      add("quality_review");
      if (classification.type === "image") add("image_generation");
      if (classification.type === "video") add("video_generation");
      if (classification.type === "audio") {
        add("audio_generation");
        add("music_generation");
      }
      break;

    case "link_research":
      add("web_research");
      add("source_evaluation");
      add("browser_or_web_access");
      add("link_validation");
      break;

    case "file_operations":
      add("file_operations");
      add("document_generation");
      add("document_analysis");
      add("quality_review");
      break;

    case "automation":
      add("scheduling");
      add("monitoring");
      add("task_execution");
      break;

    case "account_automation":
      add("account_control");
      add("browser_automation");
      add("task_execution");
      add("verification");
      break;

    case "meeting":
      add("meeting_control");
      add("voice_processing");
      add("task_execution");
      add("verification");
      break;

    case "project_autopilot":
      add("project_autopilot");
      add("task_decomposition");
      add("planning");
      add("verification");
      add("web_research");
      add("task_execution");
      break;

    case "business":
      add("market_analysis");
      add("planning");
      add("content_generation");
      add("analytics");
      break;

    case "planning":
      add("task_decomposition");
      add("planning");
      add("verification");
      break;

    default:
      add("reasoning");
      add("response_generation");
      break;
  }

  if (
    containsAny(text, [
      "database",
      "postgres",
      "sql",
      "data"
    ])
  ) {
    add("database_operations");
  }

  if (
    containsAny(text, [
      "github",
      "git",
      "deploy",
      "deployment",
      "render",
      "hosting"
    ])
  ) {
    add("deployment");
  }

  if (
    containsAny(text, [
      "browser",
      "website",
      "web page",
      "internet"
    ])
  ) {
    add("browser_or_web_access");
  }

  if (
    containsAny(text, [
      "file",
      "pdf",
      "document",
      "upload",
      "download"
    ])
  ) {
    add("file_operations");
  }

  if (
    containsAny(text, [
      "voice",
      "speak",
      "audio",
      "listen"
    ])
  ) {
    add("voice_processing");
  }

  if (
    containsAny(text, [
      "youtube",
      "youtube channel",
      "upload to youtube",
      "publish on youtube"
    ])
  ) {
    add("youtube_publishing");
  }

  if (
    containsAny(text, [
      "account",
      "konti",
      "login",
      "sign in",
      "post for me",
      "send for me"
    ])
  ) {
    add("account_control");
    add("browser_automation");
  }

  return capabilities;
}

/* ============================================================
 * PLAN GENERATION
 * ============================================================
 */

function buildPlan(task, classification, capabilities) {
  const steps = [];

  steps.push({
    step: 1,
    name: "Understand",
    action:
      "Understand the objective, constraints, expected output, and success criteria.",
    status: "planned"
  });

  steps.push({
    step: 2,
    name: "Plan",
    action:
      "Create an execution plan using the capabilities required by the task.",
    status: "planned"
  });

  if (
    capabilities.includes("web_research") ||
    capabilities.includes("browser_or_web_access")
  ) {
    steps.push({
      step: steps.length + 1,
      name: "Research",
      action:
        "Gather relevant information from permitted sources and evaluate source reliability.",
      status: "planned"
    });
  }

  if (
    capabilities.includes("code_generation") ||
    capabilities.includes("software_architecture")
  ) {
    steps.push({
      step: steps.length + 1,
      name: "Build",
      action:
        "Create or modify the required software components.",
      status: "planned"
    });
  }

  if (
    capabilities.includes("media_generation")
  ) {
    steps.push({
      step: steps.length + 1,
      name: "Create",
      action:
        "Generate or transform the requested media.",
      status: "planned"
    });
  }

  if (
    capabilities.includes("account_control") ||
    capabilities.includes("browser_automation")
  ) {
    steps.push({
      step: steps.length + 1,
      name: "Authorized Action",
      action:
        "Use the connected account only within granted scopes and explicit authorization boundaries.",
      status: "planned"
    });
  }

  if (
    capabilities.includes("meeting_control")
  ) {
    steps.push({
      step: steps.length + 1,
      name: "Meeting",
      action:
        "Join or create the authorized meeting, listen, respond, and verify meeting actions.",
      status: "planned"
    });
  }

  if (
    capabilities.includes("scheduling") ||
    capabilities.includes("monitoring")
  ) {
    steps.push({
      step: steps.length + 1,
      name: "Automate",
      action:
        "Configure recurring execution, monitoring, or scheduling where supported.",
      status: "planned"
    });
  }

  steps.push({
    step: steps.length + 1,
    name: "Test",
    action:
      "Test the result against the task requirements and detect failures.",
    status: "planned"
  });

  steps.push({
    step: steps.length + 1,
    name: "Repair",
    action:
      "If a recoverable failure occurs, diagnose it and prepare a safe correction.",
    status: "planned"
  });

  steps.push({
    step: steps.length + 1,
    name: "Verify",
    action:
      "Verify correctness, completeness, safety, and consistency of the result.",
    status: "planned"
  });

  steps.push({
    step: steps.length + 1,
    name: "Deliver",
    action:
      "Return the verified result and relevant execution information to the user.",
    status: "planned"
  });

  return steps;
}

/* ============================================================
 * VERIFICATION REQUIREMENTS
 * ============================================================
 */

function buildVerification(classification, capabilities) {
  const checks = [
    "Task objective satisfied",
    "Required output is present",
    "No known execution errors remain",
    "Result is internally consistent"
  ];

  if (
    capabilities.includes("code_generation") ||
    capabilities.includes("software_architecture")
  ) {
    checks.push("Software structure is syntactically valid");
    checks.push("Relevant tests pass");
  }

  if (
    capabilities.includes("web_research")
  ) {
    checks.push("Research sources are identified");
    checks.push("Claims are separated from unsupported assumptions");
  }

  if (
    capabilities.includes("deployment")
  ) {
    checks.push("Deployment status is verified before claiming success");
  }

  if (capabilities.includes("account_control")) {
    checks.push("Requested account scope and authorization were valid");
    checks.push("External action result was independently verified");
  }

  if (capabilities.includes("meeting_control")) {
    checks.push("Meeting identity, participation, and response outcome were verified");
  }

  if (capabilities.includes("youtube_publishing")) {
    checks.push("Published media exists and returned platform metadata is verified");
  }

  if (
    classification.type === "automation"
  ) {
    checks.push("Schedule or monitoring configuration is verified");
  }

  return {
    required: true,
    checks
  };
}

/* ============================================================
 * MAIN ANALYZER
 * ============================================================
 */

function analyzeTask(task, context = {}) {
  const normalizedTask = normalizeText(task);

  if (!normalizedTask) {
    throw new Error(
      "Task orchestration requires a non-empty task."
    );
  }

  const chatProfile = context?.chatProfile || null;
  let classification = classifyTask(normalizedTask);

  // A selected General Chat mode is an explicit routing hint. It may
  // specialize an otherwise general request, but it never overrides a
  // stronger task classification such as an explicit software build.
  const modeType = {
    research: "research",
    coding: "software_engineering",
    creative: "content_creation",
    image: "image",
    audio: "audio",
    video: "video",
    files: "file_operations",
    automation: "automation",
    agent: "project_autopilot"
  }[String(chatProfile?.mode || "").toLowerCase()];
  if (modeType && (classification.type === "general" || classification.confidence < 0.9)) {
    classification = {
      type: modeType,
      confidence: 0.85,
      reason: "The user selected the " + String(chatProfile.mode) + " General Chat mode."
    };
  }

  const { understandIntent, buildDependencyPlan } = require("./intent-understanding");
  const intent = understandIntent(normalizedTask);
  const { buildReasoningFrame } = require("./reasoning-frame");

  // Use the deeper intent layer to recover clearly expressed multilingual
  // tasks that the legacy classifier does not yet recognize. Never override
  // an explicit non-general classification or a user-selected specialist mode.
  if (classification.type === "general" &&
      intent.classification.type !== "general" &&
      intent.classification.decision === "route" &&
      intent.classification.confidence >= 0.62) {
    classification = { ...intent.classification };
  }

  const capabilities = detectCapabilities(normalizedTask, classification);
  for (const capability of Array.isArray(chatProfile?.capabilities) ? chatProfile.capabilities : []) {
    const normalizedCapability = String(capability || "").trim().toLowerCase();
    if (normalizedCapability && !capabilities.includes(normalizedCapability)) {
      capabilities.push(normalizedCapability);
    }
  }

  const capabilityEvaluation =
    evaluateCapabilities(capabilities);

  const { buildApprovalRequirements } = require("./human-approval-gates");
  const approvalRequirements = buildApprovalRequirements({ riskFlags: intent.riskFlags });

  const { assessPreflight } = require("./central-intelligence-preflight");
  const preflight = assessPreflight({
    task: normalizedTask,
    intent,
    capabilities,
    capabilityEvaluation,
    constraints: intent.constraints
  });

  const routing =
    routeTask(classification, capabilities);

  const agentTeam =
    buildAgentTeam({
      taskType: classification.type,
      capabilities
    });

  const plan =
    buildPlan(
      normalizedTask,
      classification,
      capabilities
    );

  const verification =
    buildVerification(
      classification,
      capabilities
    );

  return {
    engine: {
      name: ENGINE_NAME,
      version: ENGINE_VERSION
    },

    task: normalizedTask,

    context: {
      userId:
        context?.userId || null,

      sessionId:
        context?.sessionId || null,

      chatMode:
        chatProfile?.mode || "auto"
    },

    classification,

    intent,
    reasoning: buildReasoningFrame({ task: normalizedTask, classification, constraints: intent.constraints, riskFlags: intent.riskFlags, capabilities }),
    dependencyPlan: buildDependencyPlan({ classification, capabilities, plan, riskFlags: intent.riskFlags }),
    preflight,
    approvalRequirements,

    chatProfile: chatProfile ? { ...chatProfile, capabilities: [...(chatProfile.capabilities || [])] } : null,

    capabilities,

    capabilityEvaluation,

    routing,

    agentTeam,

    plan,

    verification,

    status: "ready",

    execution: {
      mode: "analysis_only",
      toolsExecuted: false,
      externalActionsExecuted: false
    },

    createdAt:
      new Date().toISOString()
  };
}

/* ============================================================
 * PLAN SUMMARY
 * ============================================================
 */

function summarizePlan(taskAnalysis) {
  if (!taskAnalysis) {
    return {
      engine: ENGINE_NAME,
      version: ENGINE_VERSION,
      status: "empty"
    };
  }

  const classification =
    taskAnalysis.classification || {};

  const plan =
    Array.isArray(taskAnalysis.plan)
      ? taskAnalysis.plan
      : [];

  return {
    engine: ENGINE_NAME,

    version: ENGINE_VERSION,

    status:
      taskAnalysis.status ||
      "ready",

    classification: {
      type:
        classification.type ||
        "unknown",

      confidence:
        classification.confidence ??
        0
    },

    capabilities:
      Array.isArray(
        taskAnalysis.capabilities
      )
        ? taskAnalysis.capabilities
        : [],

    steps:
      plan.map((step) => ({
        step: step.step,
        name: step.name,
        status: step.status
      })),

    verification:
      taskAnalysis.verification || {
        required: true,
        checks: []
      },

    preflight:
      taskAnalysis.preflight || null
  };
}

/* ============================================================
 * PUBLIC API
 * ============================================================
 */

module.exports = {
  analyzeTask,
  summarizePlan,

  // Exported for future unit tests and
  // future orchestration modules.
  classifyTask,
  detectCapabilities,
  buildPlan,
  buildVerification
};
