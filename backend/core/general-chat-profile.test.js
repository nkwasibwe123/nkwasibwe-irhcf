"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  resolveGeneralChatProfile,
  listGeneralChatModes
} = require("./general-chat-profile");

test("General Chat exposes the planned unified modes without claiming provider availability", () => {
  const modes = listGeneralChatModes();
  assert.deepEqual(modes.map(mode => mode.id), [
    "auto", "instant", "deep_think", "research", "study",
    "coding", "creative", "analysis", "compare",
    "image", "audio", "video", "files", "automation", "agent"
  ]);
});

test("research mode requires live research and source evaluation", () => {
  const profile = resolveGeneralChatProfile({ mode: "research" });
  assert.equal(profile.taskType, "research");
  assert.equal(profile.requiresLiveResearch, true);
  assert.ok(profile.capabilities.includes("web_research"));
  assert.ok(profile.capabilities.includes("source_evaluation"));
});

test("coding mode requests task execution but preserves the execution budget gate", () => {
  const profile = resolveGeneralChatProfile({ mode: "coding" });
  assert.equal(profile.taskType, "software");
  assert.ok(profile.capabilities.includes("task_execution"));
  assert.equal(profile.budgetPolicy, "enforce_existing_provider_budget");
  assert.equal(profile.fallbackPolicy, "configured_eligible_adapters_only");
});

test("explicit task type and media requirements are merged safely", () => {
  const profile = resolveGeneralChatProfile({
    mode: "study",
    taskType: "video",
    mediaType: "video",
    capabilities: ["source_evaluation", "source_evaluation"]
  });
  assert.equal(profile.taskType, "video");
  assert.equal(profile.mediaType, "video");
  assert.deepEqual(profile.capabilities, [
    "reasoning", "structured_output", "source_evaluation", "video_understanding"
  ]);
});

test("unknown mode and task values fall back to safe Auto defaults", () => {
  const profile = resolveGeneralChatProfile({
    mode: "untrusted-mode",
    taskType: "run-shell",
    responseLanguage: ""
  });
  assert.equal(profile.mode, "auto");
  assert.equal(profile.taskType, "general");
  assert.equal(profile.responseLanguage, "auto");
  assert.equal(profile.requiresVerification, true);
});

test("multimodal hints map to understanding requirements, not unsupported generation claims", () => {
  const image = resolveGeneralChatProfile({ mediaType: "image" });
  const audio = resolveGeneralChatProfile({ mediaType: "audio" });
  assert.ok(image.capabilities.includes("image_understanding"));
  assert.ok(audio.capabilities.includes("audio_understanding"));
  assert.ok(!image.capabilities.includes("image_generation"));
});


test("authenticated /api/chat applies the selected profile to agent execution and response metadata", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(server, /resolveGeneralChatProfile\(\{/);
  assert.match(server, /chatProfile: generalChatProfile/);
  assert.match(server, /generalChat:\s*\{/);
  assert.match(server, /availableModes: listGeneralChatModes\(\)/);
  assert.match(server, /Boolean\(chatProfile && chatProfile\.requiresLiveResearch\)/);
});


test("main composer exposes all General Chat modes and sends the selected mode", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.join(__dirname, "..", "..");
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
  for (const mode of Object.keys(require("./general-chat-profile").GENERAL_CHAT_MODES)) {
    assert.match(html, new RegExp("option value=\"" + mode + "\""));
  }
  assert.match(app, /document\.getElementById\("generalChatMode"\)\?\.value \|\| "auto"/);
  assert.match(html, /app\.js\?v=\d+\.\d+\.\d+/);
  assert.match(html, /style\.css\?v=\d+\.\d+\.\d+/);
});

test("mode response budgets distinguish quick answers from deeper coding and reasoning", () => {
  const instant = resolveGeneralChatProfile({ mode: "instant" });
  const deep = resolveGeneralChatProfile({ mode: "deep_think" });
  const coding = resolveGeneralChatProfile({ mode: "coding" });
  assert.equal(instant.maxResponseTokens, 700);
  assert.equal(deep.maxResponseTokens, 2400);
  assert.equal(coding.maxResponseTokens, 2400);
  assert.ok(deep.maxResponseTokens > instant.maxResponseTokens);
  assert.ok(deep.maxResponseTokens <= 2400);
});

test("agent provider calls use the selected profile's bounded response budget", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.ok(server.includes("maxTokens:\n            chatProfile?.maxResponseTokens || 1500"));
  assert.ok(server.includes("openaiMaxTokens:\n            chatProfile?.maxResponseTokens || 1500"));
  assert.ok(server.includes("geminiMaxTokens:\n            chatProfile?.maxResponseTokens || 1500"));
  assert.ok(server.includes("groqMaxTokens:\n            chatProfile?.maxResponseTokens || 1500"));
});
test("General Chat exposes dedicated media, files, automation and agent modes", () => {
  const modes = listGeneralChatModes();
  for (const id of ["image", "audio", "video", "files", "automation", "agent"]) {
    assert.ok(modes.some(mode => mode.id === id), id + " mode must be available in the composer.");
  }
  assert.equal(resolveGeneralChatProfile({ mode: "image" }).executionIntent, "media_image");
  assert.equal(resolveGeneralChatProfile({ mode: "audio" }).executionIntent, "media_audio");
  assert.equal(resolveGeneralChatProfile({ mode: "video" }).executionIntent, "media_video");
  assert.equal(resolveGeneralChatProfile({ mode: "files" }).executionIntent, "file_operations");
  assert.equal(resolveGeneralChatProfile({ mode: "automation" }).requiresLongRunning, true);
  assert.equal(resolveGeneralChatProfile({ mode: "agent" }).executionIntent, "project_autopilot");
});

test("media and automation modes identify capabilities that still need discovery", () => {
  const image = resolveGeneralChatProfile({ mode: "image" });
  const audio = resolveGeneralChatProfile({ mode: "audio" });
  const video = resolveGeneralChatProfile({ mode: "video" });
  assert.ok(image.capabilities.includes("image_generation"));
  assert.ok(audio.capabilities.includes("music_generation"));
  assert.ok(video.capabilities.includes("video_generation"));
});

test("composer dispatches media modes to media services and long-running modes to the task queue", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.join(__dirname, "..", "..");
  const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
  assert.match(app, /\["image", "audio", "video"\]\.includes\(selectedChatMode\)/);
  assert.match(app, /generateImageFromPrompt\(taskText\)/);
  assert.match(app, /generateMusicFromPrompt\(taskText\)/);
  assert.match(app, /generateSpeechFromText\(taskText\)/);
  assert.match(app, /generateVideoFromPrompt\(taskText\)/);
  assert.match(app, /selectedChatMode === "agent" \|\| selectedChatMode === "automation"/);
  assert.match(app, /selectedChatMode === "audio" && selectedAttachments\.length === 1/);
});

test("the selected mode reaches task analysis and long-running work enters the durable task queue", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(server, /chatProfile: generalChatProfile/);
  assert.match(server, /generalChatProfile\?\.requiresLongRunning === true/);
});



test("chat route does not overwrite a failed agent result as success", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const routeStart = server.indexOf('"/api/chat"');
  const routeEnd = server.indexOf("// AGENT TASK ENDPOINT", routeStart);
  const route = server.slice(routeStart, routeEnd);
  assert.match(route, /success:\s*result\?\.success !== false/);
});


test("General Chat returns and restores the conversation session after provider failure", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.join(__dirname, "..", "..");
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const routeStart = server.indexOf('"/api/chat"');
  const routeEnd = server.indexOf("// AGENT TASK ENDPOINT", routeStart);
  const route = server.slice(routeStart, routeEnd);
  const sendStart = app.indexOf("async function sendMessage()");
  const sendEnd = app.indexOf("async function ", sendStart + 30);
  const send = app.slice(sendStart, sendEnd > sendStart ? sendEnd : app.length);
  assert.match(route, /sessionId:\s*error\?\.sessionId/);
  assert.match(send, /error\?\.response\?\.sessionId/);
  assert.match(send, /saveSessionId\(failedSessionId\)/);
});


test("General Chat supports bounded DOCX, PPTX, XLSX and PDF extraction", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.join(__dirname, "..", "..");
  const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.match(app, /extension === "docx" \|\| extension === "pptx" \|\| extension === "xlsx"/);
  assert.match(app, /extractor\.extractPdfText\(file,\s*null,\s*\{\s*language:\s*"eng\+fra"\s*\}\)/);
  assert.match(html, /office-text-extractor\.js/);
  assert.match(app, /extension === "pdf"/);
  
});

test("agent memory writes require explicit user consent", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.join(__dirname, "..", "..");
  const server = fs.readFileSync(path.join(root, "backend", "server.js"), "utf8");
  const userMemoryStart = server.indexOf('registerAgentAction(\n\n  "memory.create"');
  const longMemoryStart = server.indexOf('registerAgentAction(\n\n  "memory.create_long_term"');
  const userMemoryEnd = server.indexOf('// LONG-TERM MEMORY CREATE ACTION', userMemoryStart);
  const longMemoryEnd = server.indexOf('// GET USER MEMORY ACTION', longMemoryStart);
  const userMemoryAction = server.slice(userMemoryStart, userMemoryEnd);
  const longMemoryAction = server.slice(longMemoryStart, longMemoryEnd);
  assert.match(userMemoryAction, /context\.input\?\.consent !== true/);
  assert.match(longMemoryAction, /context\.input\?\.consent !== true/);
  assert.match(userMemoryAction, /MEMORY_CONSENT_REQUIRED/);
  assert.match(longMemoryAction, /MEMORY_CONSENT_REQUIRED/);
});

test("audio mode recognizes music requests with real word boundaries", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.join(__dirname, "..", "..");
  const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
  assert.ok(app.includes(String.raw`const musicIntent = /\b(song|music|indirimbo|umuziki)\b/i.test(taskText);`));
});
