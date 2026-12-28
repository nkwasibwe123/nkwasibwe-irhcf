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

  // One-word follow-ups are context-dependent. Let the real chat model
  // interpret them whenever an earlier assistant turn exists.
  const lastUserIndex = Array.isArray(messages)
    ? messages.map(item => item?.role).lastIndexOf("user")
    : -1;
  const hasPriorAssistantTurn = lastUserIndex > 0 &&
    messages.slice(0, lastUserIndex).some(item =>
      item?.role === "assistant" &&
      (typeof item.content === "string"
        ? item.content.trim().length > 0
        : Array.isArray(item.content) && item.content.some(part => typeof part?.text === "string" && part.text.trim()))
    );

  const normalized = text.toLowerCase().replace(/[.!?,。！？]+$/g, "").trim();
  const englishGreeting = /^(hi|hello|hey|good morning|good afternoon|good evening|howdy|yo)$/i.test(normalized);
  const kinyarwandaGreeting = /^(muraho|mwaramutse|mwiriwe|amakuru|bite)$/i.test(normalized);
  const frenchGreeting = /^(bonjour|salut|bonsoir)$/i.test(normalized);
  const swahiliGreeting = /^(habari|hujambo|mambo)$/i.test(normalized);
  const thanks = /^(thanks|thank you|thx|urakoze|murakoze|merci|asante)$/i.test(normalized);
  const asksHow = /^(how are you|how are you doing|you good|amakuru yawe|nonese umeze ute|none se umeze ute|umeze ute se|umeze ute|umezute se|amakuru imeze|comment allez-vous|ça va|habari yako|uko aje)$/i.test(normalized);
  const asksIdentity = /^(who are you|what are you|uri nde|witwa nde|tu es qui|qui êtes-vous|wewe ni nani)$/i.test(normalized);
  const asksCapabilities = /^(what can you do|how can you help me|what do you do|ushobora gukora iki|wafasha iki|tu peux faire quoi|unaweza kufanya nini)$/i.test(normalized);
  const farewell = /^(bye|goodbye|see you|good night|murabeho|urabeho|ijoro ryiza|au revoir|kwaheri)$/i.test(normalized);
  const asksClarification = /^(what|huh|sorry what|what\?)$/i.test(normalized);
  const affirmative = /^(yes|yeah|yep|yego|yee|ndabyemeye|sawa)$/i.test(normalized);

  if (hasPriorAssistantTurn && (asksClarification || affirmative)) return null;

  let content = null;
  if (thanks) {
    if (/urakoze|murakoze/.test(normalized)) content = "Nawe urakoze! Ndi hano kugufasha.";
    else if (normalized === "merci") content = "Avec plaisir ! Je suis là pour vous aider.";
    else if (normalized === "asante") content = "Karibu! Nipo hapa kukusaidia.";
    else content = "You're welcome! I'm here to help.";
  } else if (asksHow) {
    if (/amakuru yawe|nonese|none se|umeze ute|umezute|amakuru imeze/.test(normalized)) content = "Ni meza, urakoze kubaza! Wowe se umeze ute? Nakugirira iki uyu munsi?";
    else if (/comment|ça va/.test(normalized)) content = "Je vais bien, merci ! Et vous ? Comment puis-je vous aider ?";
    else if (/habari yako|uko aje/.test(normalized)) content = "Nzuri, asante! Na wewe uko aje? Nikusaidie nini leo?";
    else content = "I'm doing well, thanks for asking! What would you like to work on today?";
  } else if (asksIdentity) {
    if (/uri nde|witwa nde/.test(normalized)) content = "Ndi Nkwasibwe IRHCF, umufasha wa AI. Ushobora kumbwira icyo ushaka kugeraho, tugafatanya kugikora.";
    else if (/tu es qui|qui êtes-vous/.test(normalized)) content = "Je suis Nkwasibwe IRHCF, un assistant IA. Dites-moi ce que vous souhaitez faire.";
    else if (/wewe ni nani/.test(normalized)) content = "Mimi ni Nkwasibwe IRHCF, msaidizi wa AI. Niambie ungependa kufanya nini.";
    else content = "I'm Nkwasibwe IRHCF, an AI assistant. Tell me what you'd like to understand or accomplish.";
  } else if (asksCapabilities) {
    if (/ushobora|wafasha/.test(normalized)) content = "Nshobora kugufasha gusobanukirwa ibibazo, kwandika, gutegura gahunda no kuganira nawe. Ibikorwa bisaba model cyangwa service itaboneka nzakubwira aho bigarukira aho kwigira nk'aho byakozwe.";
    else if (/tu peux/.test(normalized)) content = "Je peux vous aider à comprendre, rédiger, organiser des idées et planifier. Pour les actions qui nécessitent un service indisponible, je vous l'indiquerai clairement.";
    else if (/unaweza/.test(normalized)) content = "Naweza kusaidia kueleza, kuandika, kupanga mawazo na mipango. Nitaeleza wazi ikiwa huduma fulani haipatikani.";
    else content = "I can help explain topics, write and revise content, organize ideas, plan work, and reason through problems. Some actions depend on connected tools or an available AI model.";
  } else if (farewell) {
    if (/murabeho|urabeho|ijoro ryiza/.test(normalized)) content = "Murabeho! Urakoze kuganira nanjye. Uzagaruke igihe cyose ushakiye ubufasha.";
    else if (/au revoir/.test(normalized)) content = "Au revoir ! À bientôt.";
    else if (/kwaheri/.test(normalized)) content = "Kwaheri! Karibu tena.";
    else content = "Goodbye! It was nice chatting with you. Come back whenever you need help.";
  } else if (asksClarification) {
    content = "What would you like to know? Add the topic or a little context, and I will answer directly.";
  } else if (affirmative) {
    if (/yego|yee|ndabyemeye/.test(normalized)) content = "Yego, ndabyumvise. Ni iki nakomerezaho cyangwa ngukorere?";
    else content = "Yes, I understand. What would you like me to do next?";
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
  error.providerFailures = failures.map(item => {
    const retryAfterSeconds = Number.isFinite(Number(item?.retryAfterSeconds))
      ? Math.max(0, Math.min(86400, Number(item.retryAfterSeconds)))
      : null;
    return {
      provider: String(item?.provider || item?.adapter || "unknown").slice(0, 40),
      code: String(item?.code || "PROVIDER_FAILED").slice(0, 80),
      status: Number.isFinite(Number(item?.status)) ? Number(item.status) : null,
      ...(retryAfterSeconds === null ? {} : { retryAfterSeconds })
    };
  });
  return error;
}

module.exports = { lastUserText, buildOfflineSmallTalkResponse, createProviderUnavailableError };
