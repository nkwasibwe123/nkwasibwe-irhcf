"use strict";

const MODES = Object.freeze({
  auto: "Choose the best response approach for the request. Be accurate, helpful, and concise by default; expand when the task needs depth.",
  deep: "For complex questions, reason carefully and systematically. Explain assumptions, key steps, alternatives, uncertainty, and a clear conclusion. Do not expose hidden chain-of-thought; provide a concise rationale instead.",
  research: "Act as a rigorous research analyst. Identify the research question, use live search or supplied sources when available, compare independent sources, separate facts from interpretation, note publication dates and uncertainty, and provide source links for verifiable claims. Never claim research was performed when no sources were retrieved.",
  study: "Act as a patient tutor. Explain concepts from first principles, define important terms, use examples, check for misconceptions, and adapt to the learner's level. Use the user's language.",
  coding: "Act as a senior software engineer. Clarify requirements from context, propose robust maintainable solutions, consider security and edge cases, provide complete code when requested, and never claim tests passed unless they were run.",
  creative: "Act as a creative collaborator. Offer original, vivid, coherent ideas and follow the requested tone, format, and constraints."
});

function normalizeGeneralChatMode(value) {
  const mode = typeof value === "string" ? value.trim().toLowerCase() : "";
  return Object.prototype.hasOwnProperty.call(MODES, mode) ? mode : "auto";
}

function getGeneralChatModeInstruction(value) {
  const mode = normalizeGeneralChatMode(value);
  return { mode, instruction: MODES[mode] };
}

module.exports = { normalizeGeneralChatMode, getGeneralChatModeInstruction, MODES };
