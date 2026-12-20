"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createProjectManifest, validateRelativePath, evaluateProjectEvidence,
  buildImprovementSuggestions, canPreviewProject
} = require("./software-factory-contract");

function manifest(overrides = {}) {
  return createProjectManifest({
    name: "Nkwasibwe demo",
    kind: "static_website",
    stack: "HTML/CSS/JavaScript",
    userRequirements: ["Create a responsive website with working navigation."],
    files: [
      { path: "index.html", purpose: "Entry page" },
      { path: "style.css", purpose: "Styles" },
      { path: "script.js", purpose: "Interactions" },
      { path: "README.md", purpose: "Instructions" }
    ],
    acceptanceCriteria: [
      { id: "AC-001", description: "All requested pages exist", check: "file_exists" },
      { id: "AC-002", description: "JavaScript parses", check: "syntax" },
      { id: "AC-003", description: "Build and interaction checks pass", check: "build" }
    ],
    ...overrides
  });
}
function completeEvidence() {
  return {
    files: ["index.html", "style.css", "script.js", "README.md"].map(path => ({ path, bytes: 20, contentPresent: true })),
    checks: ["AC-001", "AC-002", "AC-003"].map(id => ({ criterionId: id, status: "passed", evidence: "Executed and passed: " + id }))
  };
}

test("creates a stable manifest preserving user requirements and optional suggestions", () => {
  const one = manifest();
  const two = manifest();
  assert.equal(one.projectId, two.projectId);
  assert.equal(one.userRequirements[0], "Create a responsive website with working navigation.");
  assert.equal(one.files.length, 4);
});

test("rejects missing requirements, unsupported project kinds and unsafe paths", () => {
  assert.throws(() => manifest({ userRequirements: [] }), /requirements/i);
  assert.throws(() => manifest({ kind: "imaginary" }), /project kind/i);
  for (const path of ["../secret", "/etc/passwd", "C:\\secret.txt", ".env", "node_modules/pkg/index.js"]) {
    assert.equal(validateRelativePath(path).valid, false, path);
  }
});

test("rejects duplicate file paths and duplicate acceptance criteria", () => {
  assert.throws(() => manifest({ files: [{ path: "index.html" }, { path: "INDEX.html" }] }), /duplicate/i);
  assert.throws(() => manifest({ acceptanceCriteria: [
    { id: "same", description: "one", check: "syntax" },
    { id: "same", description: "two", check: "build" }
  ] }), /duplicate/i);
});

test("does not mark projects verified when files or acceptance evidence are missing", () => {
  const result = evaluateProjectEvidence(manifest(), { files: [], checks: [] });
  assert.equal(result.verified, false);
  assert.equal(result.status, "blocked");
  assert.ok(result.blockers.some(item => item.startsWith("missing_file:")));
  assert.ok(result.blockers.some(item => item.startsWith("acceptance_not_verified:")));
});

test("requires explicit evidence and rejects duplicate, unexpected and failed check records", () => {
  const evidence = completeEvidence();
  evidence.checks[0].evidence = "";
  evidence.checks.push({ criterionId: "AC-002", status: "passed", evidence: "duplicate" });
  evidence.checks.push({ criterionId: "AC-999", status: "passed", evidence: "not in manifest" });
  evidence.checks.push({ criterionId: "AC-003", status: "failed", evidence: "build failed" });
  const result = evaluateProjectEvidence(manifest(), evidence);
  assert.equal(result.verified, false);
  assert.ok(result.blockers.some(item => item.startsWith("duplicate_evidence:")));
  assert.ok(result.blockers.some(item => item.startsWith("unexpected_evidence:")));
  assert.ok(result.blockers.some(item => item.startsWith("failed_check:")));
});

test("only marks a static website preview ready after the complete evidence gate", () => {
  const project = manifest();
  assert.equal(canPreviewProject(project, { files: [], checks: [] }).ready, false);
  assert.equal(canPreviewProject(project, completeEvidence()).mode, "static_bundle");
});

test("dynamic application preview requires a healthy HTTPS isolated runtime", () => {
  const project = manifest({ kind: "web_application" });
  assert.equal(canPreviewProject(project, { previewUrl: "http://localhost:3000", previewHealth: "healthy" }).ready, false);
  assert.equal(canPreviewProject(project, { previewUrl: "https://preview.example.test", previewHealth: "healthy" }).mode, "isolated_runtime");
});

test("keeps unrequested improvements as suggestions requiring user approval", () => {
  const project = manifest({ optionalRecommendations: ["Add dark mode"] });
  const [accepted, proposed] = buildImprovementSuggestions(project, [
    "Add dark mode",
    { description: "Add analytics", category: "product" }
  ]);
  assert.equal(accepted.requiresUserApproval, false);
  assert.equal(proposed.requiresUserApproval, true);
});
