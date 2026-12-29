"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("provider diagnostics never dump raw Groq response bodies", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.doesNotMatch(server, /\[GROQ RAW RESPONSE\]/);
  assert.doesNotMatch(server, /JSON\.stringify\(data\)/);
  assert.match(server, /\[GROQ RESPONSE\]/);
  assert.match(server, /status:\s*response\.status/);
  assert.match(server, /hasError:\s*Boolean\(data\?\.error\)/);
});

test("zero-cost execution requires an explicitly budget-approved provider and blocks paid fallback", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(server, /const zeroCostProviderAvailable = getAvailableProviders\(\)\.length > 0 \|\|/);
  assert.match(server, /localModelGenerator\?\.configured === true && isProviderAllowedByBudget\("local"\)/);
  assert.match(server, /openrouter:\s*Boolean\(OPENROUTER_API_KEY\)/);
  assert.match(server, /options\.zeroCostOnly === true && !zeroCostProviderAvailable/);
  assert.match(server, /\.\.\.\(options\.zeroCostOnly === true \? \{ zeroCostOnly: true \} : \{\}\)/);
});

test("local provider health uses validated generator configuration rather than raw env presence", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(server, /configured:\s*localModelConfigured/);
  assert.match(server, /available:\s*localModelConfigured/);
  assert.match(server, /model:\s*localModelConfigured\s*\?\s*localModelGenerator\.model\s*:\s*null/);
});

test("agent execution logs prompt length instead of the user's raw prompt", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = server.indexOf('"[AGENT] Starting execution:"');
  assert.ok(start >= 0, "agent execution log must exist");
  const end = server.indexOf(");", start);
  const logBlock = server.slice(start, end);
  assert.match(logBlock, /taskLength:\s*task\.length/);
  assert.doesNotMatch(logBlock, /\n\s*task\s*\n/);
});
