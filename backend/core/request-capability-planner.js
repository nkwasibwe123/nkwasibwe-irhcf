"use strict";

const crypto = require("crypto");
const { CAPABILITIES, normalizeCapabilityName } = require("./capability-engine");

const INTENTS = Object.freeze([
  { capability: "software_architecture", patterns: [/\barchitect(?:ure)?\b/, /system design/, /technical design/] },
  { capability: "code_generation", patterns: [/\b(build|create|make|develop|generate|implement|code|program)\b/, /website|web app|mobile app|api|backend|frontend|software|application/, /kora\s+(urubuga|application|porogaramu)|korera\s+(urubuga|application|porogaramu)|nyubaka\s+(urubuga|porogaramu)|ndema|ndeme\s+(urubuga|porogaramu)|porogaramu\s+nshya|urubuga\s+rushya/i] },
  { capability: "debugging", patterns: [/\b(fix|debug|repair|resolve)\b/, /error|bug|broken|not working|fails?/, /kosora|ikosa|amakosa|ntibikora|ntikora|byanze|gikemure|gikemura/i] },
  { capability: "testing", patterns: [/\b(test|testing|qa|quality assurance)\b/, /regression|unit test|integration test/, /geragez[ae]|ikizamini|ibizamini|igenzura ry\s+imikorere/i] },
  { capability: "web_research", patterns: [/\b(research|investigate|compare|find sources|look up)\b/, /latest|current information|evidence/, /ubushakashatsi|shakisha amakuru|gereranya|amakuru agezweho|ibimenyetso/i] },
  { capability: "media_generation", patterns: [/\b(generate|create|make)\b/, /image|picture|illustration|artwork|poster|logo/, /ishusho|amashusho|ifoto|amafoto|igishushanyo|ikirango/i] },
  { capability: "media_processing", patterns: [/\b(edit|trim|cut|convert|compress)\b/, /video|audio|photo|image file|mp3|mp4/, /hindura video|gukata video|gutunganya video|hindura amajwi|gutunganya amafoto|gabanya ingano/i] },
  { capability: "voice_processing", patterns: [/\b(transcribe|transcription|speech|voice|speak|listen)\b/, /audio to text|text to speech/, /ijwi|amajwi|vuga|kumva|hindura ijwi mu nyandiko|andika ibyo navuze/i] },
  { capability: "deployment", patterns: [/\b(deploy|publish|host|release)\b/, /production|render|cloud server/, /shyira kuri internet|tangaza urubuga|ishyire kuri server/i] },
  { capability: "browser_or_web_access", patterns: [/\b(download|browse|open website|web page)\b/, /browser|internet|website url/] },
  { capability: "scheduling", patterns: [/\b(schedule|remind|recurring|every day|weekly)\b/, /ibutsa|kwibutsa|tegura igihe|gahunda ya buri munsi|buri cyumweru/i] },
  { capability: "monitoring", patterns: [/\b(monitor|health check|status check|observe)\b/, /uptime|logs|metrics/, /kurikirana|genzura uko ikora|reba status|serivisi ihagaze/i] },
  { capability: "analytics", patterns: [/\b(analy[sz]e|analytics|dashboard|report|statistics)\b/, /metrics|data analysis/, /sesengura|isesengura|raporo|ibarurishamibare|imibare/i] },
  { capability: "market_analysis", patterns: [/\b(market|business plan|competitor|pricing strategy)\b/, /ubucuruzi|isoko|gahunda y\s+ubucuruzi|igiciro cy\s+ibicuruzwa|abahanganye ku isoko/i] }
]);


const SPECIALIZED_FEATURES = Object.freeze([
  { capability: "ecommerce_storefront", patterns: [/e.?commerce|online store|shopping cart|product catalog|sell products/, /isoko ryo kuri internet|urubuga rwo kugurishirizaho|amaduka yo kuri internet|gucuruza kuri internet|gura kandi ugurishe/i] },
  { capability: "messaging_platform", patterns: [/messaging app|chat app|direct messages|private messaging|group chat/, /ubutumwa bwihariye|kuganira n\s+inshuti|urubuga rwo kuganiriraho|kohereza ubutumwa/i] },
  { capability: "social_network", patterns: [/social network|social media platform|friends feed|social feed/, /imbuga nkoranyambaga|urubuga rw['’]?\\s*inshuti|gusangiza amakuru n\s+inshuti/i] },
  { capability: "video_editor_module", patterns: [/video editor|video editing app|edit videos|timeline editor/, /guhindura amashusho ya video|gutunganya video|gukata amashusho ya video/i] },
  { capability: "image_generation_module", patterns: [/image generator|image generation|generate images|ai image creator/] },
  { capability: "download_manager", patterns: [/download manager|download videos|download files|offline downloader/] },
  { capability: "multilingual_translation", patterns: [/translation app|translate languages|multilingual translator|language translator/, /ubusobanuro bw\s+indimi|guhindura indimi|umusemuzi w['’]?\\s*indimi/i] },
  { capability: "document_ocr", patterns: [/ocr|scan documents|document scanner|extract text from images/, /gusoma inyandiko iri ku ifoto|gukuramo amagambo ku mafoto|gusikana inyandiko/i] },
  { capability: "calendar_productivity", patterns: [/calendar app|appointment booking|meeting scheduler|event planner/, /kalendari|gahunda y\s+inama|guteganya gahunda|gahunda y\s+ibikorwa/i] },
  { capability: "learning_management", patterns: [/learning management|online learning platform|course platform|student portal/, /urubuga rwo kwigira|amasomo yo kuri internet|urubuga rw\s+abanyeshuri/i] },
  { capability: "career_portal", patterns: [/job portal|career platform|recruitment platform|job application tracker/, /urubuga rw\s+akazi|gushaka akazi|gusaba akazi kuri internet/i] },
  { capability: "payment_integration", patterns: [/payment gateway|mobile money integration|checkout integration|accept payments/, /kwishyura kuri internet|kwishyura kuri telefoni|mobile money|kwakira ubwishyu/i] },
  { capability: "voice_assistant", patterns: [/voice assistant|conversational voice app|real.?time voice assistant/, /umufasha uvugana n['’]?\\s*umuntu|ubwenge buvugana n['’]?\\s*umuntu|porogaramu ivugana n['’]?\\s*ijwi/i] }
]);

const RISK_PATTERNS = Object.freeze({
  externalAction: /\b(send|publish|post|buy|purchase|pay|transfer|delete|invite|message|email|deploy)\b/i,
  handlesCredentials: /\b(password|api key|secret|credential|login|sign in|authenticate)\b/i,
  handlesUserData: /\b(personal data|identity|passport|cv|medical|financial|bank|private file)\b/i
});

function classifyRequestedCapabilities(task) {
  const text = String(task || "").trim().slice(0, 100000);
  const lower = text.toLowerCase();
  const matched = [];
  for (const intent of INTENTS) {
    if (intent.patterns.some(pattern => pattern.test(lower))) matched.push(intent.capability);
  }
  for (const feature of SPECIALIZED_FEATURES) {
    if (feature.patterns.some(pattern => pattern.test(lower))) matched.push(feature.capability);
  }
  if (!matched.length) matched.push("reasoning");
  return [...new Set(matched.map(normalizeCapabilityName))];
}

function buildUserRequirementManifest(task) {
  const sourceText = String(task ?? "");
  if (!sourceText.trim()) throw new Error("A task description is required.");
  if (sourceText.includes("\u0000")) throw new Error("Task text contains a null byte and cannot be stored safely.");
  if (sourceText.length > 100000) throw new Error("Task text exceeds the 100000-character storage limit; nothing was truncated.");
  // Keep every original character in sourceText. Segments are an additional
  // checklist, never a replacement or lossy summary of the user's message.
  const segments = [];
  for (const rawLine of sourceText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const pieces = line.length > 1200
      ? line.split(/(?<=[.!?。！？])\s+(?=[^\s])/u)
      : [line];
    for (const piece of pieces) {
      const value = piece.trim();
      if (value) segments.push(value);
    }
  }
  const requirements = segments.map((text, index) => ({
    id: `REQ-${String(index + 1).padStart(3, "0")}`,
    sourceSegment: text,
    status: "PENDING",
    evidence: null
  }));
  return {
    version: "1.0.0",
    sourceText,
    sourceLength: sourceText.length,
    sourceSha256: crypto.createHash("sha256").update(sourceText, "utf8").digest("hex"),
    requirementCount: requirements.length,
    requirements,
    completionRule: "Every requirement must be implemented or explicitly marked BLOCKED with a reason; never silently omit or claim complete without evidence."
  };
}

function buildRequestCapabilityPlan({ task, registry = [] } = {}) {
  const text = String(task || "").trim().slice(0, 100000);
  if (!text) throw new Error("A task description is required.");
  const required = classifyRequestedCapabilities(text);
  const registered = new Map(registry.map(item => [
    normalizeCapabilityName(item.name || item.key), item
  ]));
  const capabilities = required.map(name => {
    const contract = CAPABILITIES[name] || null;
    const persisted = registered.get(name) || null;
    const present = Boolean(persisted && persisted.enabled !== false);
    const declared = Boolean(contract && contract.status === "available");
    return {
      name,
      category: contract?.category || "uncategorized",
      declaredAvailable: declared,
      registered: Boolean(persisted),
      enabled: persisted ? persisted.enabled !== false : false,
      state: present && declared ? "REUSE_CANDIDATE" :
        persisted || declared ? "VERIFY_OR_COMPOSE" : "MISSING_BUILD_REQUIRED"
    };
  });
  const missing = capabilities.filter(item => item.state === "MISSING_BUILD_REQUIRED");
  const verify = capabilities.filter(item => item.state === "VERIFY_OR_COMPOSE");
  const externalAction = RISK_PATTERNS.externalAction.test(text);
  const handlesCredentials = RISK_PATTERNS.handlesCredentials.test(text);
  const handlesUserData = RISK_PATTERNS.handlesUserData.test(text);
  const risk = handlesCredentials ? "critical" : (externalAction || handlesUserData) ? "high" : "medium";
  return {
    version: "1.0.0",
    mode: "fast_capability_preflight",
    requiredCapabilities: capabilities,
    missingCapabilities: missing.map(item => item.name),
    verificationRequired: verify.map(item => item.name),
    executionStrategy: missing.length ? "BUILD_MISSING_MODULE_IN_ISOLATED_WORKSPACE" :
      verify.length ? "VERIFY_AND_COMPOSE_EXISTING_MODULES" : "REUSE_EXISTING_MODULES",
    buildPlan: missing.length ? {
      required: true,
      parallelizable: missing.length > 1,
      stages: ["SPECIFY_CONTRACT", "RESEARCH_LIGHTWEIGHT_OPTIONS", "BUILD_ISOLATED_MODULE",
        "UNIT_AND_INTEGRATION_TEST", "SECURITY_AND_REGRESSION_CHECK", "REGISTER_AFTER_APPROVAL"],
      productionMutationAllowed: false
    } : { required: false, stages: [], productionMutationAllowed: false },
    risk,
    approvalGates: {
      externalActions: externalAction,
      credentials: handlesCredentials,
      userData: handlesUserData,
      productionChanges: true
    },
    userTaskPreserved: true,
    generatedAt: new Date().toISOString()
  };
}

module.exports = { INTENTS, SPECIALIZED_FEATURES, classifyRequestedCapabilities, buildRequestCapabilityPlan, buildUserRequirementManifest };
