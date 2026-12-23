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

test("a configured local model remains eligible when cloud providers are disabled", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(
    server,
    /!Object\.values\(configured\)\.some\(Boolean\) && localModelGenerator\?\.configured !== true/
  );
  assert.match(server, /localModelGenerator\.generateText\(normalizedMessages, options\)/);
});
