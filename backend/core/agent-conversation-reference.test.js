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
  const end = serverSource.indexOf("// PHASE 4 — AGENT EXECUTOR ADAPTER", start);
  assert.ok(start >= 0 && end > start, "agent executor source must be present");
  const executor = serverSource.slice(start, end);
  const conversationReady = executor.indexOf("await ensureAgentConversation(");
  const userPersistedMatch = executor.match(/const userMessage\s*=\s*await persistAgentMessage\(\s*conversation,\s*"user",\s*validatedTask\s*\);/);
  const userPersisted = userPersistedMatch ? executor.indexOf(userPersistedMatch[0]) : -1;
  const firstModelCall = executor.indexOf("await executeAIProvider(");
  assert.ok(conversationReady >= 0, "conversation must be created or loaded");
  assert.ok(userPersisted > conversationReady, "user message must be saved after conversation creation");
  assert.ok(firstModelCall > userPersisted, "user message must be saved before provider execution");
  assert.equal((executor.match(/persistAgentMessage\(\s*conversation,\s*"user"/g) || []).length, 1, "the user turn must not be duplicated after success");
});


test("failed AI execution returns the durable conversation reference", () => {
  const start = serverSource.indexOf("async function executeNkwasibweAgent");
  const end = serverSource.indexOf("// PHASE 4 — AGENT EXECUTOR ADAPTER", start);
  const executor = serverSource.slice(start, end);
  assert.match(executor, /error\.sessionId\s*=\s*conversation\?\.session_id\s*\|\|\s*null/);
  assert.match(executor, /error\.conversation\s*=\s*conversation\s*\?/);
});


test("research-unavailable chat response retains its saved conversation session", () => {
  const start = serverSource.indexOf("async function executeNkwasibweAgent");
  const end = serverSource.indexOf("// PHASE 4 — AGENT EXECUTOR ADAPTER", start);
  const executor = serverSource.slice(start, end);
  assert.match(executor, /success:\s*false,\s*sessionId:\s*conversation\?\.session_id\s*\|\|\s*null/);
  assert.match(executor, /conversation:\s*conversation\s*\?/);
});

test("research-gate responses are persisted before returning to the caller", () => {
  const start = serverSource.indexOf("async function executeNkwasibweAgent");
  const end = serverSource.indexOf("// PHASE 4 — AGENT EXECUTOR ADAPTER", start);
  const executor = serverSource.slice(start, end);
  const researchMessage = executor.indexOf("const researchUnavailableMessage");
  const persistAssistant = executor.indexOf('await persistAgentMessage(\n    conversation,\n    "assistant",\n    researchUnavailableMessage');
  const earlyReturn = executor.indexOf("return {", researchMessage);
  assert.ok(researchMessage >= 0 && persistAssistant > researchMessage,
    "the research-unavailable assistant response must be persisted");
  assert.ok(earlyReturn > persistAssistant,
    "the research-gate return must happen after persistence");
});

test("provider failures persist a safe assistant status without exposing provider errors", () => {
  const start = serverSource.indexOf("async function executeNkwasibweAgent");
  const end = serverSource.indexOf("// PHASE 4 — AGENT EXECUTOR ADAPTER", start);
  const executor = serverSource.slice(start, end);
  assert.match(executor, /if \(conversation && !assistantResponsePersisted\)/);
  assert.match(executor, /Your message was saved, but the service could not complete the response/);
  assert.match(executor, /Ubutumwa bwawe bwabitswe, ariko sinabashije kurangiza igisubizo/);
  assert.doesNotMatch(executor, /persistAgentMessage\(conversation,\s*"assistant",\s*error\.message/);
});
