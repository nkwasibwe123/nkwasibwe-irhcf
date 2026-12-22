"use strict";

function lastUserText(messages) {
  if (!Array.isArray(messages)) return "";
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const item = messages[index];
    if (item?.role !== "user") continue;
    const content = item.content;
    if (typeof content === "string") return content.trim();
    if (Array.isArray(content)) {
      return content.map(part => typeof part?.text === "string" ? part.text : "").join(" ").trim();
    }
  }
  return "";
}

function buildOfflineSmallTalkResponse(messages) {
  const text = lastUserText(messages)
    .replace(/\s*\[Response language preference:[\s\S]*?\]\s*/gi, " ")
    .trim();
  if (!text || text.length > 80) return null;

  const normalized = text.toLowerCase().replace(/[.!?,。！？]+$/g, "").trim();
  const englishGreeting = /^(hi|hello|hey|good morning|good afternoon|good evening|howdy|yo)$/i.test(normalized);
  const kinyarwandaGreeting = /^(muraho|mwaramutse|mwiriwe|amakuru|bite)$/i.test(normalized);
  const frenchGreeting = /^(bonjour|salut|bonsoir)$/i.test(normalized);
  const swahiliGreeting = /^(habari|hujambo|mambo)$/i.test(normalized);
  const thanks = /^(thanks|thank you|thx|urakoze|murakoze|merci|asante)$/i.test(normalized);

  let content = null;
  if (thanks) {
    if (/urakoze|murakoze/.test(normalized)) content = "Nawe urakoze! Ndi hano kugufasha.";
    else if (normalized === "merci") content = "Avec plaisir ! Je suis là pour vous aider.";
    else if (normalized === "asante") content = "Karibu! Nipo hapa kukusaidia.";
    else content = "You're welcome! I'm here to help.";
  } else if (kinyarwandaGreeting) {
    content = "Muraho neza! Ndi Nkwasibwe IRHCF. Nakugirira iki uyu munsi?";
  } else if (frenchGreeting) {
    content = "Bonjour ! Je suis Nkwasibwe IRHCF. Comment puis-je vous aider aujourd'hui ?";
  } else if (swahiliGreeting) {
    content = "Habari! Mimi ni Nkwasibwe IRHCF. Nikusaidie nini leo?";
  } else if (englishGreeting) {
    content = "Hi! I'm Nkwasibwe IRHCF. How can I help you today?";
  }

  return content ? { choices: [{ message: { role: "assistant", content } }], provider: "offline-small-talk" } : null;
}

function createProviderUnavailableError(cause) {
  const failures = Array.isArray(cause?.failures) ? cause.failures : [];
  const error = new Error(
    "Nkwasibwe IRHCF cannot reach an available AI model right now. Please restore at least one AI provider's quota or configure a working local model, then try again."
  );
  error.code = "AI_PROVIDERS_UNAVAILABLE";
  error.status = 503;
  error.providerFailures = failures.map(item => ({
    provider: String(item?.provider || item?.adapter || "unknown").slice(0, 40),
    code: String(item?.code || "PROVIDER_FAILED").slice(0, 80),
    status: Number.isFinite(Number(item?.status)) ? Number(item.status) : null
  }));
  return error;
}

module.exports = { lastUserText, buildOfflineSmallTalkResponse, createProviderUnavailableError };
