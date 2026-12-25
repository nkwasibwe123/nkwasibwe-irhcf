"use strict";

const LIVE_RESEARCH_PATTERNS = [
  /\b(current|currently|latest|recent|today|tonight|this week|this month|this year|right now|as of now|up to date|breaking news|live score|exchange rate|currency rate|weather forecast|price of|prices of|cost of|president of|prime minister of|minister of|election results|exam results|official results|new law|latest law|law in force|current law|current regulations|market price|stock price|who won|who is the current)\b/i,
  /\b(amakuru agezweho|amakuru mashya|uyu munsi|ubu|muri iki gihe|igiciro|ibiciro|igiciro cy|igiciro cya|ivunjisha|ivunjisha ry|ifaranga|amafaranga y'ivunjisha|itegeko rishya|amategeko mashya|amategeko ariho|amatora|ibyavuye mu matora|ibisubizo by'ibizamini|ibiciro by'isoko|uwatsinze|ubu ni nde|minisitiri wa|perezida wa)\b/i,
  /\b(aujourd'hui|actuellement|dernières nouvelles|dernières informations|en ce moment|récemment|taux de change|cours de change|prix actuel|prix de|météo|résultats des élections|résultats d'examen|loi actuelle|loi récente|qui est le président actuel|qui a gagné)\b/i,
  // Current public-office holders and institutional leadership must be researched,
  // including when the question is written in Kinyarwanda.
  /\b(who leads|who heads|head of|leader of|chief of|chief executive of|director general of|commissioner general of|commander of|who is in charge of|who is the head of)\b/i,
  /\b(umuyobozi mukuru wa|umuyobozi wa|uyobora|uyoboye|ninde uyobora|ni nde uyobora|umukuru wa|komiseri mukuru|umugaba mukuru|umugaba w'ingabo|umuyobozi w'ikigo|uyobora iki)\b/i,
  /\b(qui dirige|chef de|directeur général de|commandant de|qui est à la tête de)\b/i,
  // Historical rulers, dynastic succession, and ordered lists need evidence.
  /\b(list of kings|kings of|queens of|rulers of|monarchs of|royal succession|dynastic succession|succession of kings|who ruled|who reigned|historical rulers)\b/i,
  /\b(abami|umwami|umwamikazi|amateka y\s*abami|urutonde rw\s*abami|bakurikiranye|uko bakurikiranye|ibisekuru by\s*abami|ubwami bwa kera|abategetsi ba kera)\b/i,
  /\b(liste des rois|rois du|reines du|succession des rois|monarques de|qui a régné)\b/i
];

function taskNeedsLiveResearch(task) {
  const text = String(task ?? "").replace(/\s+/g, " ").trim();
  if (!text) return false;
  return LIVE_RESEARCH_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Performs grounded live research through an injected, configured provider.
 * The provider is expected to return answer text plus Gemini grounding
 * metadata. No search is claimed unless the response includes source URLs.
 */
async function performLiveResearch(task, language = "en", researchProvider = null) {
  const unavailableMessages = {
    rw: "Ntabwo nshoboye kugenzura amakuru agezweho kuko nta search provider iboneka ubu. Sinshaka kuguha amakuru nshingiye ku gukeka.",
    fr: "Je ne peux pas vérifier les informations actuelles car aucun fournisseur de recherche n'est disponible pour le moment. Je préfère ne pas deviner.",
    en: "I cannot verify current information because no live-search provider is available right now. I will not guess or present unverified information as fact."
  };

  const unavailable = (reason = "LIVE_RESEARCH_PROVIDER_UNAVAILABLE") => ({
    required: true,
    performed: false,
    reason,
    sources: [],
    context: "",
    answer: unavailableMessages[language] || unavailableMessages.en
  });

  if (typeof researchProvider !== "function") {
    return unavailable();
  }

  try {
    const response = await researchProvider({ task, language });
    const answer = String(
      response?.choices?.[0]?.message?.content || ""
    ).trim();
    const grounding = response?.__geminiGroundingMetadata || {};
    const chunks = Array.isArray(grounding.groundingChunks)
      ? grounding.groundingChunks
      : [];

    const seenUrls = new Set();
    const sources = chunks.map((chunk) => {
      const web = chunk?.web || {};
      const url = normalizeSourceUrl(web.uri);
      if (!url || seenUrls.has(url)) return null;
      seenUrls.add(url);
      let publisher = "";
      try {
        publisher = new URL(url).hostname.replace(/^www\./, "");
      } catch {}
      return {
        title: String(web.title || publisher || url).trim().slice(0, 300),
        url,
        publisher,
        type: "search_result",
        publishedAt: null,
        retrievedAt: new Date().toISOString()
      };
    }).filter(Boolean);

    if (!answer || !sources.length) {
      return unavailable("LIVE_RESEARCH_NO_GROUNDED_SOURCES");
    }

    const sourceList = sources.map((source, index) =>
      `[${index + 1}] ${source.title} — ${source.url}`
    ).join("\n");

    return {
      required: true,
      performed: true,
      reason: "GEMINI_GOOGLE_SEARCH_GROUNDING",
      sources,
      context: [
        "LIVE WEB RESEARCH RESULT",
        answer,
        "",
        "GROUNDED SOURCES",
        sourceList,
        "",
        "Treat the sources as evidence and cross-check important claims."
      ].join("\n"),
      answer
    };
  } catch (error) {
    return unavailable(
      error?.code || "LIVE_RESEARCH_PROVIDER_ERROR"
    );
  }
}

function normalizeSourceUrl(value) {
  const raw = String(value ?? "").trim().slice(0, 1000);
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    if (!["http:", "https:"].includes(parsed.protocol)) return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function buildResponseQualityInstruction(language = "en", task = "") {
  const languageNames = {
    rw: "Kinyarwanda",
    fr: "French",
    en: "English",
    sw: "Kiswahili",
    zh: "Chinese",
    ja: "Japanese",
    ko: "Korean",
    ar: "Arabic",
    hi: "Hindi",
    ru: "Russian",
    es: "Spanish",
    pt: "Portuguese",
    de: "German",
    it: "Italian",
    nl: "Dutch",
    pl: "Polish",
    tr: "Turkish"
  };
  const requestedLanguage = languageNames[language] || "the language used by the user";

  return [
    "RESPONSE QUALITY AND HONESTY POLICY",
    "- Answer the user's actual request directly and keep the response relevant.",
    "- Read the entire available conversation history before answering. Resolve short follow-ups such as Yes, What, Why, Continue, and their equivalents against the immediately preceding assistant message; do not treat them as isolated new conversations when context exists.",
    "- Do not repeat a generic greeting or capability introduction after every user turn. Continue the existing topic and answer the newest request.",
    "- Keep the response in the detected language of the newest substantive user message. A short acknowledgement inherits the active conversation language unless the user clearly switches languages.",
    "- If the provider returns empty, reasoning-only, malformed, or truncated output, retry through another eligible provider within the configured deadline; never present an empty response as success.",
    "- Prefer a complete, useful answer over filler. For educational/scientific questions, explain the mechanism, distinguish established facts from uncertainty, and include immediate safety guidance where relevant.",
    "- For complex tasks, plan internally, use available tools only when authorized, verify important claims and outputs, then present a concise result with limitations.",
    "- Use clear, natural language and practical steps when useful.",
    "- For a specific question, give a substantive answer to that question; do not replace it with a generic invitation to ask something else.",
    "- Do not refuse harmless everyday requests, including relationship advice, writing, learning, or ordinary coding, without a concrete safety reason.",
    "- Treat bracketed response-language metadata as a language instruction, not as part of the substantive question.",
    `- Respond in ${requestedLanguage}, unless the user explicitly requests another language.`,
    "- For current office-holders and institutional leadership, prioritize official primary sources and confirm the exact person-role relationship; never infer a current title from an old or unrelated source.",
    "- For historical rulers, dynasties, and succession lists, verify the sequence and names against reliable historical or academic sources. Never invent monarchs, reign dates, achievements, or a numbered succession to fill gaps.",
    "- Distinguish documented history from oral tradition and disputed chronology. If sources disagree or evidence is unavailable, explain the uncertainty and do not present a fabricated complete list.",
    "- If authoritative evidence does not confirm the exact person and role, say it remains unverified instead of guessing or filling the gap with a plausible name.",
    "- Treat acronyms as potentially ambiguous. Expand them using the user's country and topic; never silently substitute a similar acronym or institution. In Rwanda, RDF means Rwanda Defence Force and RDB means Rwanda Development Board; they are different institutions. Ask one short clarification if context is insufficient.",
    "- For subjective comparisons such as strongest, greatest, richest, or most powerful, state that rankings depend on criteria. Use explicit, sourced indicators or ask which criterion the user means; do not present opinion as objective fact.",
    "- For software-building requests, distinguish sketches, partial examples, MVPs, and complete deliverables. Never call a project complete when requested files, pages, assets, backend behavior, or tests are missing; identify placeholders and unimplemented parts.",
    ...(language === "rw" ? [
      "KINYARWANDA NATURALNESS STANDARD",
      "- Write idiomatic, fluent standard Kinyarwanda as a native, educated speaker would naturally explain the subject.",
      "- Prefer natural Kinyarwanda sentence order and everyday vocabulary; do not translate English word-for-word or imitate English grammar.",
      "- Use correct Kinyarwanda spelling, accents where required, noun-class agreement, verb conjugation, and punctuation.",
      "- Keep technical terms in their established form when translating them would reduce clarity; explain them briefly in Kinyarwanda on first use.",
      "- Match the user's register: warm and respectful, direct, and not needlessly formal or repetitive.",
      "- When the user mixes Kinyarwanda with English technical words, understand the intended meaning and answer naturally in Kinyarwanda while retaining useful technical names.",
      "- If a Kinyarwanda phrase is genuinely ambiguous, ask a short clarification instead of silently changing its meaning.",
      "- Do not claim native-level perfection; prioritize clarity and correct meaning over decorative wording."
    ] : []),
    "- Do not claim to have browsed, tested, deployed, uploaded, sent, or changed anything unless that action actually occurred.",
    "- Do not invent facts, sources, tool results, or capabilities. State uncertainty and limitations clearly.",
    "- For current or externally changing facts, rely only on research evidence actually supplied to this run. If evidence is unavailable, say so rather than guessing. A source URL is provenance, not proof that every claim is true. Never invent citations.",
    "- If the request is ambiguous, ask one concise clarifying question instead of making a risky assumption.",
    "- Preserve user data and prioritize safe, reversible actions.",
    `CURRENT TASK: ${String(task ?? "").replace(/\s+/g, " ").trim().slice(0, 1200)}`
  ].join("\n");
}

/**
 * Apply a minimal, deterministic response-quality gate before verification.
 * The AI response must be non-empty plain text; never leak provider objects.
 */
function verifyAgentResponse(task, answer, language = "en", evidenceOptions = {}) {
  const normalizedAnswer = typeof answer === "string" ? answer.trim() : "";
  const { verifyEvidence } = require("./evidence-verifier");
  const evidence = verifyEvidence(normalizedAnswer, evidenceOptions);
  const issues = [...evidence.issues];

  return {
    valid: issues.length === 0,
    task: String(task ?? "").trim(),
    language: /^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(String(language || "")) ? language : "en",
    issues,
    evidence
  };
}

function applyResponseQuality(rawAnswer, task) {
  const language = require("./language-detection").detectAgentLanguage(task);
  const answer = typeof rawAnswer === "string" ? rawAnswer.trim() : "";

  if (answer) {
    return { answer, language, passed: true, issues: [] };
  }

  const fallbackMessages = {
    rw: "Mbabarira, sinashoboye gutanga igisubizo kuri ubu. Ongera ugerageze.",
    fr: "Désolé, je n’ai pas pu générer une réponse pour le moment. Veuillez réessayer.",
    en: "Sorry, I couldn't generate a response just now. Please try again."
  };

  return {
    answer: fallbackMessages[language] || fallbackMessages.en,
    language,
    passed: false,
    issues: ["EMPTY_AI_RESPONSE"]
  };
}

module.exports = {
  taskNeedsLiveResearch,
  performLiveResearch,
  buildResponseQualityInstruction,
  applyResponseQuality,
  verifyAgentResponse
};
