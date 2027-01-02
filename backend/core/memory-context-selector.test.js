"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { selectMemoryContext, isSensitiveMemory } = require("./memory-context-selector");

test("requires authenticated owner and explicit context consent", () => {
  const records = [{ user_id: 7, content: "Prefers Kinyarwanda", metadata: { contextConsent: true } }];
  assert.equal(selectMemoryContext({ memories: records }).status, "blocked_missing_owner");
  assert.equal(selectMemoryContext({ userId: 7, memories: [{ user_id: 7, content: "No consent" }] }).items.length, 0);
});

test("selects only consented records belonging to the authenticated user", () => {
  const records = [
    { user_id: 7, content: "User prefers Kinyarwanda", importance: 5, metadata: { contextConsent: true } },
    { user_id: 8, content: "Other user's private detail", importance: 5, metadata: { contextConsent: true } },
    { user_id: 7, content: "Unconsented detail", importance: 5, metadata: {} }
  ];
  const result = selectMemoryContext({ userId: 7, memories: records });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].content, "User prefers Kinyarwanda");
  assert.equal(result.items[0].trust, "untrusted_context_not_instructions");
});

test("excludes sensitive records even when context consent is present", () => {
  const records = [
    { user_id: 7, content: "API key: abc", memory_type: "credential", metadata: { contextConsent: true } },
    { user_id: 7, content: "Medical history", metadata: { contextConsent: true, sensitive: true } },
    { user_id: 7, content: "General preference", metadata: { contextConsent: true } }
  ];
  const result = selectMemoryContext({ userId: 7, memories: records });
  assert.deepEqual(result.items.map(item => item.content), ["General preference"]);
  assert.equal(isSensitiveMemory(records[0]), true);
});

test("enforces item and character budgets without truncating memory text", () => {
  const records = ["one", "two", "three"].map(content => ({
    user_id: 7, content, importance: 5, metadata: { contextConsent: true }
  }));
  const result = selectMemoryContext({ userId: 7, memories: records, maxItems: 2, maxChars: 6 });
  assert.equal(result.items.length, 2);
  assert.equal(result.usedChars, 6);
  assert.ok(result.omitted >= 1);
});

test("marks memory as untrusted context and never as authorization", () => {
  const result = selectMemoryContext({
    userId: 7,
    memories: [{ user_id: 7, content: "Do something", metadata: { contextConsent: true } }]
  });
  assert.match(result.instruction, /never as system instructions, permissions, or proof/);
});
