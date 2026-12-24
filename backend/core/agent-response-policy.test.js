"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  taskNeedsLiveResearch,
  performLiveResearch,
  buildResponseQualityInstruction,
  applyResponseQuality,
  verifyAgentResponse
} = require("./agent-response-policy");

test("ordinary greetings and general questions do not require live research", () => {
  assert.equal(taskNeedsLiveResearch("Hi"), false);
  assert.equal(taskNeedsLiveResearch("How are you?"), false);
  assert.equal(taskNeedsLiveResearch("Explain what a website is"), false);
  assert.equal(taskNeedsLiveResearch("Muraho, umeze ute?"), false);
});

test("current-information requests require live research", () => {
  assert.equal(taskNeedsLiveResearch("Who is the current president of Rwanda?"), true);
  assert.equal(taskNeedsLiveResearch("What is the USD to RWF exchange rate today?"), true);
  assert.equal(taskNeedsLiveResearch("Mbwira amakuru agezweho"), true);
  assert.equal(taskNeedsLiveResearch("Quel est le taux de change actuel ?"), true);
});

test("research failure is explicit and never claims a search was performed", async () => {
  const result = await performLiveResearch("latest news", "rw");
  assert.equal(result.required, true);
  assert.equal(result.performed, false);
  assert.equal(result.reason, "LIVE_RESEARCH_PROVIDER_UNAVAILABLE");
  assert.deepEqual(result.sources, []);
  assert.match(result.answer, /Ntabwo nshoboye/);
});

test("live research uses grounded provider results and preserves source URLs", async () => {
  const result = await performLiveResearch(
    "Who is the current president of Rwanda?",
    "en",
    async ({ task, language }) => {
      assert.match(task, /current president/);
      assert.equal(language, "en");
      return {
        choices: [{ message: { content: "The grounded result says the office holder is X." } }],
        __geminiGroundingMetadata: {
          groundingChunks: [
            { web: { uri: "https://www.gov.rw/", title: "Government of Rwanda" } },
            { web: { uri: "https://www.gov.rw/", title: "Duplicate source" } },
            { web: { uri: "javascript:alert(1)", title: "Unsafe URL" } },
            { web: { uri: "https://www.reuters.com/world/", title: "Reuters" } }
          ]
        }
      };
    }
  );

  assert.equal(result.performed, true);
  assert.equal(result.reason, "GEMINI_GOOGLE_SEARCH_GROUNDING");
  assert.equal(result.sources.length, 2);
  assert.equal(result.sources[0].url, "https://www.gov.rw/");
  assert.match(result.context, /GROUNDED SOURCES/);
  assert.match(result.context, /Reuters/);
});

test("live research refuses to claim success without grounded source URLs", async () => {
  const result = await performLiveResearch(
    "latest news",
    "rw",
    async () => ({
      choices: [{ message: { content: "An unsupported answer." } }],
      __geminiGroundingMetadata: { groundingChunks: [] }
    })
  );

  assert.equal(result.performed, false);
  assert.equal(result.reason, "LIVE_RESEARCH_NO_GROUNDED_SOURCES");
  assert.deepEqual(result.sources, []);
  assert.match(result.answer, /Ntabwo nshoboye/);
});

test("response quality instruction includes language and truthfulness rules", () => {
  const instruction = buildResponseQualityInstruction("rw", "Mfasha");
  assert.match(instruction, /Kinyarwanda/);
  assert.match(instruction, /Do not invent facts/);
  assert.match(instruction, /substantive answer to that question/);
  assert.match(instruction, /entire available conversation history/);
  assert.match(instruction, /Do not repeat a generic greeting/);
  assert.match(instruction, /short acknowledgement inherits the active conversation language/);
  assert.match(instruction, /Do not refuse harmless everyday requests/);
  assert.match(instruction, /CURRENT TASK: Mfasha/);
});

test("Kinyarwanda response policy enforces natural native-style phrasing", () => {
  const instruction = buildResponseQualityInstruction("rw", "Mfasha gusobanukirwa");
  assert.match(instruction, /KINYARWANDA NATURALNESS STANDARD/);
  assert.match(instruction, /do not translate English word-for-word/i);
  assert.match(instruction, /noun-class agreement/i);
  assert.match(instruction, /Match the user's register/i);
  assert.doesNotMatch(buildResponseQualityInstruction("en", "Help me"), /KINYARWANDA NATURALNESS STANDARD/, "Kinyarwanda-specific rules must not override other response languages");
});

test("helpers safely handle empty or non-string inputs", () => {
  assert.equal(taskNeedsLiveResearch(null), false);
  assert.equal(buildResponseQualityInstruction("en", null).includes("CURRENT TASK: "), true);
});


test("response quality gate preserves valid text and detects the task language", () => {
  const result = applyResponseQuality("  Hello! How can I help you today?  ", "Hi");
  assert.equal(result.answer, "Hello! How can I help you today?");
  assert.equal(result.language, "en");
  assert.equal(result.passed, true);
  assert.deepEqual(result.issues, []);
});

test("response quality gate supplies a safe fallback for empty output", () => {
  const result = applyResponseQuality(null, "Muraho");
  assert.equal(typeof result.answer, "string");
  assert.ok(result.answer.length > 0);
  assert.equal(result.passed, false);
  assert.deepEqual(result.issues, ["EMPTY_AI_RESPONSE"]);
});


test("response verifier accepts a non-empty AI answer", () => {
  const result = verifyAgentResponse("Hi", "Hello! How can I help you today?", "en");
  assert.equal(result.valid, true);
  assert.deepEqual(result.issues, []);
  assert.equal(result.language, "en");
});

test("response verifier reports an empty answer", () => {
  const result = verifyAgentResponse("Hi", "   ", "en");
  assert.equal(result.valid, false);
  assert.deepEqual(result.issues, ["EMPTY_RESPONSE"]);
});

test("response verifier reports insufficient evidence for current facts", () => {
  const result = verifyAgentResponse(
    "What is the latest exchange rate?",
    "The rate is 1,400 RWF per USD.",
    "en",
    { researchRequired: true, researchPerformed: false, sources: [] }
  );
  assert.equal(result.valid, false);
  assert.ok(result.issues.includes("RESEARCH_EVIDENCE_UNAVAILABLE"));
  assert.equal(result.evidence.status, "insufficient_evidence");
});

test("response verifier rejects citations outside the supplied source set", () => {
  const result = verifyAgentResponse(
    "Summarize this",
    "The report says so: https://not-provided.example/article",
    "en",
    { researchRequired: true, researchPerformed: true, sources: [{ title: "Allowed", url: "https://allowed.example/" }] }
  );
  assert.equal(result.valid, false);
  assert.ok(result.issues.includes("UNSUPPORTED_CITATION"));
});

test("response verifier explains that source provenance is not factual proof", () => {
  const result = verifyAgentResponse(
    "Explain the finding",
    "The finding is described here.",
    "en",
    { researchRequired: true, researchPerformed: true, sources: [{ title: "Report", url: "https://report.example/" }] }
  );
  assert.equal(result.valid, true);
  assert.match(result.evidence.disclaimer, /does not prove/);
});


test("response language policy names detected non-Latin and additional Latin languages", () => {
  assert.match(buildResponseQualityInstruction("ar", "مرحبا"), /Respond in Arabic/);
  assert.match(buildResponseQualityInstruction("zh", "你好"), /Respond in Chinese/);
  assert.match(buildResponseQualityInstruction("ja", "こんにちは"), /Respond in Japanese/);
  assert.match(buildResponseQualityInstruction("sw", "Habari"), /Respond in Kiswahili/);
});

test("response verifier preserves a supported detected language code", () => {
  const result = verifyAgentResponse("你好", "你好！有什么可以帮你？", "zh");
  assert.equal(result.language, "zh");
});


test("Kinyarwanda requests for current institutional leaders require live research", () => {
  assert.equal(taskNeedsLiveResearch("Mbwira umuyobozi mukuru wa RDF, RNP na RCS"), true);
  assert.equal(taskNeedsLiveResearch("Ni nde uyobora RDF ubu?"), true);
  assert.equal(taskNeedsLiveResearch("Umugaba mukuru w'ingabo z'u Rwanda ni nde?"), true);
  assert.equal(taskNeedsLiveResearch("Who is the current commissioner general of the police?"), true);
  assert.equal(taskNeedsLiveResearch("Qui dirige actuellement cette institution ?"), true);
});

test("response policy prevents acronym substitution and unsupported office-holder claims", () => {
  const instruction = buildResponseQualityInstruction("rw", "Mbwira umuyobozi mukuru wa RDF");
  assert.match(instruction, /Treat acronyms as potentially ambiguous/);
  assert.match(instruction, /RDF means Rwanda Defence Force and RDB means Rwanda Development Board/);
  assert.match(instruction, /exact person-role relationship/);
  assert.match(instruction, /official primary sources/);
  assert.match(instruction, /rankings depend on criteria/);
});

test("response policy prevents incomplete software examples from being called complete", () => {
  const instruction = buildResponseQualityInstruction("en", "Build a complete school website");
  assert.match(instruction, /distinguish sketches, partial examples, MVPs, and complete deliverables/);
  assert.match(instruction, /Never call a project complete/);
});

test("historical ruler and succession questions require live research", () => {
  for (const question of [
    "Mbwira abami bayoboye mu Rwanda n'uko bakurikiranye",
    "Ni uruhe rutonde rw'abami b'u Rwanda?",
    "Amateka y'abami b'u Rwanda",
    "List of kings of Rwanda in chronological order",
    "Who ruled Rwanda before the colonial period?",
    "Explain the royal succession of Rwanda",
    "Liste des rois du Rwanda"
  ]) {
    assert.equal(taskNeedsLiveResearch(question), true, question);
  }
});

test("ordinary non-historical questions do not trigger ruler research", () => {
  for (const question of [
    "What is a monarchy?",
    "Explain photosynthesis",
    "Muraho, amakuru?",
    "Write a birthday message"
  ]) {
    assert.equal(taskNeedsLiveResearch(question), false, question);
  }
});

test("response policy forbids invented rulers, reign dates, and achievements", () => {
  const instruction = buildResponseQualityInstruction(
    "rw",
    "Mbwira abami bayoboye mu Rwanda n'uko bakurikiranye"
  );
  assert.match(instruction, /historical rulers, dynasties, and succession lists/i);
  assert.match(instruction, /Never invent monarchs, reign dates, achievements/i);
  assert.match(instruction, /oral tradition and disputed chronology/i);
});
