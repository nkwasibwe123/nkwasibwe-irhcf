"use strict";

/**
 * Unified General Chat capability contract.
 *
 * This describes the work a request needs; it does not claim that a
 * provider has a capability or bypass provider/budget/execution policy.
 * The execution engine must still select a configured, available adapter.
 */

const GENERAL_CHAT_MODES = Object.freeze({
  auto: Object.freeze({ label: "Auto", taskType: "general", capabilities: [], maxResponseTokens: 1500 }),
  instant: Object.freeze({ label: "Instant", taskType: "general", capabilities: [], maxResponseTokens: 700 }),
  deep_think: Object.freeze({ label: "Deep Think", taskType: "reasoning", capabilities: ["reasoning"], maxResponseTokens: 2400 }),
  research: Object.freeze({ label: "Research", taskType: "research", capabilities: ["web_research", "source_evaluation"], maxResponseTokens: 2000 }),
  study: Object.freeze({ label: "Study", taskType: "reasoning", capabilities: ["reasoning", "structured_output"], maxResponseTokens: 1800 }),
  coding: Object.freeze({ label: "Coding", taskType: "software", capabilities: ["reasoning", "task_execution"], maxResponseTokens: 2400 }),
  creative: Object.freeze({ label: "Creative", taskType: "general", capabilities: ["creative_generation"], maxResponseTokens: 1800 }),
  analysis: Object.freeze({ label: "Analysis", taskType: "reasoning", capabilities: ["reasoning", "structured_output"], maxResponseTokens: 1800 }),
  compare: Object.freeze({ label: "Compare", taskType: "reasoning", capabilities: ["reasoning", "source_evaluation"], maxResponseTokens: 1800 })
});

const ALLOWED_TASK_TYPES = new Set([
  "general", "reasoning", "research", "software", "multimodal",
  "image", "audio", "video", "media", "long_running"
]);

function normalize(value) {
  return String(value || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function uniqueStrings(values) {
  return [...new Set((Array.isArray(values) ? values : [])
    .map(value => normalize(value))
    .filter(Boolean))];
}

/**
 * Resolve user-facing mode and explicit task hints into a stable request
 * contract. "auto" intentionally leaves task classification to the caller.
 */
function resolveGeneralChatProfile({
  mode = "auto",
  taskType = null,
  capabilities = [],
  mediaType = null,
  responseLanguage = "auto"
} = {}) {
  const requestedMode = normalize(mode) || "auto";
  const selectedMode = Object.prototype.hasOwnProperty.call(GENERAL_CHAT_MODES, requestedMode)
    ? requestedMode
    : "auto";
  const definition = GENERAL_CHAT_MODES[selectedMode];
  const requestedTask = normalize(taskType);
  const resolvedTaskType = ALLOWED_TASK_TYPES.has(requestedTask)
    ? requestedTask
    : definition.taskType;
  const normalizedMedia = normalize(mediaType);
  const mediaCapabilities = {
    image: ["image_understanding"],
    audio: ["audio_understanding"],
    voice: ["audio_understanding", "speech_generation"],
    video: ["video_understanding"],
    document: ["document_understanding"]
  };
  const combinedCapabilities = uniqueStrings([
    ...definition.capabilities,
    ...capabilities,
    ...(mediaCapabilities[normalizedMedia] || [])
  ]);

  return Object.freeze({
    profile: "nkwasibwe_general_chat",
    mode: selectedMode,
    label: definition.label,
    taskType: resolvedTaskType,
    capabilities: Object.freeze(combinedCapabilities),
    maxResponseTokens: Math.min(2400, Math.max(500, Number(definition.maxResponseTokens) || 1500)),
    mediaType: normalizedMedia || null,
    responseLanguage: normalize(responseLanguage) || "auto",
    requiresLiveResearch: selectedMode === "research" || combinedCapabilities.includes("web_research"),
    requiresVerification: true,
    budgetPolicy: "enforce_existing_provider_budget",
    fallbackPolicy: "configured_eligible_adapters_only"
  });
}

function listGeneralChatModes() {
  return Object.entries(GENERAL_CHAT_MODES).map(([id, mode]) => ({
    id,
    label: mode.label,
    taskType: mode.taskType,
    capabilities: [...mode.capabilities]
  }));
}

module.exports = {
  GENERAL_CHAT_MODES,
  resolveGeneralChatProfile,
  listGeneralChatModes
};
