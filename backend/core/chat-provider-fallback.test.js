"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildOfflineSmallTalkResponse, createProviderUnavailableError, lastUserText } = require("./chat-provider-fallback");

test("offline small talk answers common greetings without an external provider", () => {
  assert.match(buildOfflineSmallTalkResponse([{ role: "user", content: "Hi" }]).choices[0].message.content, /How can I help/);
  assert.match(buildOfflineSmallTalkResponse([{ role: "user", content: "Muraho" }]).choices[0].message.content, /Nakugirira iki/);
  assert.match(buildOfflineSmallTalkResponse([{ role: "user", content: "Bonjour" }]).choices[0].message.content, /Comment puis-je/);
});

test("offline small talk handles common follow-up conversation in several languages", () => {
  const reply = (message) => buildOfflineSmallTalkResponse([{ role: "user", content: message }])?.choices[0]?.message?.content;
  assert.match(reply("How are you?"), /doing well/i);
  assert.match(reply("Umeze ute?"), /Ni meza/);
  assert.match(reply("Who are you?"), /AI assistant/i);
  assert.match(reply("Uri nde?"), /Ndi Nkwasibwe IRHCF/);
  assert.match(reply("What can you do?"), /explain topics/i);
  assert.match(reply("Wafasha iki?"), /Nshobora kugufasha/);
  assert.match(reply("Goodbye"), /Goodbye/i);
});

test("offline small talk does not pretend to answer substantive questions", () => {
  assert.equal(buildOfflineSmallTalkResponse([{ role: "user", content: "Explain photosynthesis" }]), null);
});

test("last user text ignores system messages and reads multimodal text parts", () => {
  assert.equal(lastUserText([{ role: "system", content: "rules" }, { role: "user", content: [{ type: "text", text: "Hello" }] }]), "Hello");
});

test("provider exhaustion is normalized with actionable status and sanitized diagnostics", () => {
  const error = createProviderUnavailableError({
    failures: [{ provider: "groq", code: "RATE_LIMIT", status: 429, message: "secret details" }]
  });
  assert.equal(error.code, "AI_PROVIDERS_UNAVAILABLE");
  assert.equal(error.status, 503);
  assert.deepEqual(error.providerFailures, [{ provider: "groq", code: "RATE_LIMIT", status: 429 }]);
  assert.doesNotMatch(error.message, /secret details/);
});


test("offline small talk understands common informal Kinyarwanda variants", () => {
  const reply = message => buildOfflineSmallTalkResponse([{ role: "user", content: message }])?.choices[0]?.message?.content;
  assert.match(reply("Nonese umeze ute?"), /Ni meza/);
  assert.match(reply("None se umeze ute?"), /Ni meza/);
  assert.match(reply("Umezute se"), /Ni meza/);
});

test("offline fallback responds usefully to one-word clarification and affirmation", () => {
  const reply = message => buildOfflineSmallTalkResponse([{ role: "user", content: message }])?.choices[0]?.message?.content;
  assert.match(reply("What"), /What would you like to know/);
  assert.match(reply("Yes"), /What would you like me to do next/);
  assert.match(reply("Yego"), /Yego, ndabyumvise/);
});


test("context-dependent one-word follow-ups are routed to the conversation model", () => {
  const messages = [
    { role: "user", content: "Can you explain why this happened?" },
    { role: "assistant", content: "I can explain the scientific mechanism. Would you like a short or detailed explanation?" },
    { role: "user", content: "Yes" }
  ];
  assert.equal(buildOfflineSmallTalkResponse(messages), null);
  assert.equal(buildOfflineSmallTalkResponse([
    { role: "assistant", content: "Here is the explanation." },
    { role: "user", content: "What?" }
  ]), null);
});

test("isolated one-word clarification and affirmation still receive offline prompts", () => {
  const reply = message => buildOfflineSmallTalkResponse([{ role: "user", content: message }])?.choices[0]?.message?.content;
  assert.match(reply("What"), /What would you like to know/);
  assert.match(reply("Yes"), /What would you like me to do next/);
});
