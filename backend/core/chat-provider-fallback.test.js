"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildOfflineSmallTalkResponse, createProviderUnavailableError, lastUserText } = require("./chat-provider-fallback");

test("offline small talk answers common greetings without an external provider", () => {
  assert.match(buildOfflineSmallTalkResponse([{ role: "user", content: "Hi" }]).choices[0].message.content, /How can I help/);
  assert.match(buildOfflineSmallTalkResponse([{ role: "user", content: "Muraho" }]).choices[0].message.content, /Nakugirira iki/);
  assert.match(buildOfflineSmallTalkResponse([{ role: "user", content: "Bonjour" }]).choices[0].message.content, /Comment puis-je/);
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
