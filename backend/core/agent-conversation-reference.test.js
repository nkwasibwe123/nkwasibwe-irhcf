"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const serverPath = path.join(__dirname, "..", "server.js");
const serverSource = fs.readFileSync(serverPath, "utf8");

test("agent chat calls the existing conversation helper", () => {
  assert.match(
    serverSource,
    /async function ensureAgentConversation\s*\(/
  );
  assert.match(
    serverSource,
    /await ensureAgentConversation\(\s*userId,\s*sessionId,\s*validatedTask\s*\)/
  );
  assert.doesNotMatch(
    serverSource,
    /await createAgentConversation\s*\(/
  );
});


test("agent chat persists the user turn before AI generation can fail", () => {
  const start = serverSource.indexOf("async function executeNkwasibweAgent");
  const end = serverSource.indexOf("// ============================================================\\n// SAVE CONVERSATION MESSAGE", start);
  assert.ok(start >= 0 && end > start, "agent executor source must be present");
  const executor = serverSource.slice(start, end);
  const conversationReady = executor.indexOf("await ensureAgentConversation(");
  const userPersisted = executor.indexOf('const userMessage = await persistAgentMessage(\\n    conversation,\\n    "user",\\n    validatedTask\\n  );');
  const firstModelCall = executor.indexOf("await executeAIProvider(");
  assert.ok(conversationReady >= 0, "conversation must be created or loaded");
  assert.ok(userPersisted > conversationReady, "user message must be saved after conversation creation");
  assert.ok(firstModelCall > userPersisted, "user message must be saved before provider execution");
  assert.equal((executor.match(/persistAgentMessage\\(\\s*conversation,\\s*"user"/g) || []).length, 1, "the user turn must not be duplicated after success");
});
