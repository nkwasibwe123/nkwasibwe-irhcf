"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { classifyRequestedCapabilities, buildRequestCapabilityPlan, buildUserRequirementManifest } = require("./request-capability-planner");

test("quickly classifies multi-capability software requests", () => {
  const result = classifyRequestedCapabilities("Build a website, test it, fix bugs and deploy it");
  assert.ok(result.includes("code_generation"));
  assert.ok(result.includes("testing"));
  assert.ok(result.includes("debugging"));
  assert.ok(result.includes("deployment"));
});

test("uses existing enabled registrations when available", () => {
  const plan = buildRequestCapabilityPlan({
    task: "Build a website",
    registry: [{ name: "code_generation", enabled: true }]
  });
  assert.equal(plan.requiredCapabilities.find(x => x.name === "code_generation").state, "REUSE_CANDIDATE");
  assert.equal(plan.buildPlan.required, false);
});

test("marks disabled or partially declared capabilities for verification", () => {
  const plan = buildRequestCapabilityPlan({
    task: "Research and build a website",
    registry: [{ name: "web_research", enabled: false }]
  });
  assert.ok(plan.verificationRequired.includes("web_research"));
});

test("creates an isolated build plan for missing capabilities without production mutation", () => {
  const plan = buildRequestCapabilityPlan({ task: "Create an advanced video editing application" });
  assert.equal(plan.executionStrategy, "BUILD_MISSING_MODULE_IN_ISOLATED_WORKSPACE");
  assert.equal(plan.buildPlan.required, true);
  assert.equal(plan.buildPlan.productionMutationAllowed, false);
});

test("detects sensitive and external side-effect requests for approval gates", () => {
  const plan = buildRequestCapabilityPlan({ task: "Publish this website using my API key" });
  assert.equal(plan.risk, "critical");
  assert.equal(plan.approvalGates.credentials, true);
  assert.equal(plan.approvalGates.externalActions, true);
});


test("detects specialized product modules that are not in the built-in capability registry", () => {
  const plan = buildRequestCapabilityPlan({
    task: "Build an e-commerce storefront with a shopping cart and secure checkout"
  });
  assert.ok(plan.missingCapabilities.includes("ecommerce_storefront"));
  assert.equal(plan.executionStrategy, "BUILD_MISSING_MODULE_IN_ISOLATED_WORKSPACE");
  assert.equal(plan.buildPlan.required, true);
});

test("detects requested media and social product modules independently of generic coding", () => {
  const video = buildRequestCapabilityPlan({ task: "Create a video editor application with a timeline" });
  const social = buildRequestCapabilityPlan({ task: "Build a social network with friends feed and private messaging" });
  assert.ok(video.missingCapabilities.includes("video_editor_module"));
  assert.ok(social.missingCapabilities.includes("social_network"));
  assert.ok(social.missingCapabilities.includes("messaging_platform"));
});

test("rejects empty tasks and preserves user text boundaries", () => {
  assert.throws(() => buildRequestCapabilityPlan({ task: " " }), /required/);
  const task = "x".repeat(110000);
  const plan = buildRequestCapabilityPlan({ task });
  assert.equal(plan.userTaskPreserved, true);
  assert.deepEqual(plan.requiredCapabilities, [{ name: "reasoning", category: "core", declaredAvailable: true, registered: false, enabled: false, state: "VERIFY_OR_COMPOSE" }]);
});


test("builds a lossless requirement checklist for every non-empty user message line", () => {
  const message = "Build the dashboard\n- Keep the original request\nKoresha Ikinyarwanda kandi ntusige na kimwe!";
  const manifest = buildUserRequirementManifest(message);
  assert.equal(manifest.sourceText, message);
  assert.equal(manifest.sourceLength, message.length);
  assert.equal(manifest.requirementCount, 3);
  assert.deepEqual(manifest.requirements.map(item => item.id), ["REQ-001", "REQ-002", "REQ-003"]);
  assert.ok(manifest.requirements.every(item => item.status === "PENDING"));
  assert.equal(manifest.sourceSha256.length, 64);
});

test("preserves long requests up to the explicit storage limit without truncation", () => {
  const message = "x".repeat(100000);
  const manifest = buildUserRequirementManifest(message);
  assert.equal(manifest.sourceText, message);
  assert.equal(manifest.sourceLength, 100000);
  assert.throws(() => buildUserRequirementManifest("x".repeat(100001)), /100000-character storage limit/);
});


test("preserves leading and trailing whitespace exactly and rejects unsafe oversized or null-byte input", () => {
  const message = "  Build this carefully\nKeep every requirement.  ";
  const manifest = buildUserRequirementManifest(message);
  assert.equal(manifest.sourceText, message);
  assert.equal(manifest.sourceLength, message.length);
  assert.throws(() => buildUserRequirementManifest("x".repeat(100001)), /100000-character storage limit/);
  assert.throws(() => buildUserRequirementManifest("safe\u0000unsafe"), /null byte/);
});


test("recognizes Kinyarwanda requests across core IRHCF workspaces", () => {
  const software = classifyRequestedCapabilities("Nkorera urubuga rushya kandi urugerageze, ukosore amakosa arimo.");
  assert.ok(software.includes("code_generation"));
  assert.ok(software.includes("testing"));
  assert.ok(software.includes("debugging"));

  const research = classifyRequestedCapabilities("Nkore ubushakashatsi ku makuru agezweho kandi unyereke ibimenyetso.");
  assert.ok(research.includes("web_research"));

  const media = classifyRequestedCapabilities("Nkorera amashusho meza, hanyuma utunganye video n'amajwi.");
  assert.ok(media.includes("media_generation"));
  assert.ok(media.includes("media_processing"));
  assert.ok(media.includes("voice_processing"));

  const operations = classifyRequestedCapabilities("Kurikirana uko serivisi ihagaze kandi utegure gahunda ya buri cyumweru.");
  assert.ok(operations.includes("monitoring"));
  assert.ok(operations.includes("scheduling"));

  const business = classifyRequestedCapabilities("Nkorera gahunda y'ubucuruzi n'isesengura ry'isoko.");
  assert.ok(business.includes("market_analysis"));
});


test("recognizes Kinyarwanda requests for specialized product workspaces", () => {
  const market = classifyRequestedCapabilities("Nubake isoko ryo kuri internet rifite uburyo bwo kwishyura kuri telefoni.");
  assert.ok(market.includes("ecommerce_storefront"));
  assert.ok(market.includes("payment_integration"));

  const communication = classifyRequestedCapabilities("Kora urubuga rw'inshuti rufite ubutumwa bwihariye bwo kuganira.");
  assert.ok(communication.includes("social_network"));
  assert.ok(communication.includes("messaging_platform"));

  const media = classifyRequestedCapabilities("Nkorera porogaramu yo gutunganya video n'amafoto.");
  assert.ok(media.includes("video_editor_module"));

  const learning = classifyRequestedCapabilities("Kora urubuga rwo kwigira no gusaba akazi kuri internet.");
  assert.ok(learning.includes("learning_management"));
  assert.ok(learning.includes("career_portal"));

  const language = classifyRequestedCapabilities("Nubake umusemuzi w'indimi n'umufasha uvugana n'umuntu.");
  assert.ok(language.includes("multilingual_translation"));
  assert.ok(language.includes("voice_assistant"));
});

test("recognizes correct Kinyarwanda first-person build verb forms", () => {
  assert.ok(classifyRequestedCapabilities("Ndema urubuga rushya.").includes("code_generation"));
  assert.ok(classifyRequestedCapabilities("Ndem[e] porogaramu nshya.").includes("code_generation"));
});
