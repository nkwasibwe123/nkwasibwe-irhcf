"use strict";

const crypto = require("node:crypto");

const PROJECT_KINDS = new Set([
  "static_website", "web_application", "full_stack_application",
  "api_service", "mobile_application", "desktop_application",
  "cli_tool", "library", "automation", "data_application"
]);
const PROJECT_STATUSES = new Set([
  "requirements", "planned", "building", "testing", "repairing",
  "preview_ready", "blocked", "verified", "failed"
]);
const CHECK_KINDS = new Set([
  "file_exists", "syntax", "unit", "integration", "build",
  "accessibility", "security", "manual_approval", "runtime"
]);
const MAX_FILES = 500;
const MAX_PATH = 240;
const MAX_ACCEPTANCE = 100;

function clean(value, max = 1000) {
  return String(value ?? "").replace(/\u0000/g, "").trim().slice(0, max);
}

function stableId(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, 16);
}

function validateRelativePath(value) {
  const path = clean(value, MAX_PATH).replace(/\\/g, "/");
  if (!path || path.startsWith("/") || /^[a-zA-Z]:/.test(path) ||
      path.split("/").some(part => !part || part === "." || part === "..") ||
      path.includes("\u0000") || path.startsWith(".git/") ||
      path === ".env" || path.startsWith(".env.") ||
      path.split("/").some(part => part.toLowerCase() === "node_modules")) {
    return { valid: false, path, error: "Unsafe or invalid project-relative file path." };
  }
  return { valid: true, path };
}

function createProjectManifest(input = {}) {
  const name = clean(input.name, 100);
  const kind = clean(input.kind, 60);
  const stack = clean(input.stack, 160);
  if (!name) throw new Error("Project name is required.");
  if (!PROJECT_KINDS.has(kind)) throw new Error("Unsupported project kind.");
  if (!stack) throw new Error("A concrete technology stack must be selected or explicitly marked as undecided.");

  const rawFiles = Array.isArray(input.files) ? input.files : [];
  if (!rawFiles.length || rawFiles.length > MAX_FILES) throw new Error("Project manifest must contain between 1 and 500 files.");
  const seen = new Set();
  const files = rawFiles.map(file => {
    const checked = validateRelativePath(file?.path);
    if (!checked.valid) throw new Error(checked.error);
    const key = checked.path.toLowerCase();
    if (seen.has(key)) throw new Error("Duplicate project file path: " + checked.path);
    seen.add(key);
    return {
      path: checked.path,
      purpose: clean(file?.purpose, 500),
      required: file?.required !== false
    };
  });

  const criteria = Array.isArray(input.acceptanceCriteria) ? input.acceptanceCriteria : [];
  if (!criteria.length || criteria.length > MAX_ACCEPTANCE) throw new Error("At least one and no more than 100 acceptance criteria are required.");
  const criterionIds = new Set();
  const acceptanceCriteria = criteria.map((criterion, index) => {
    const description = clean(criterion?.description, 1000);
    const check = clean(criterion?.check, 40);
    const id = clean(criterion?.id, 80) || "AC-" + String(index + 1).padStart(3, "0");
    if (!description || !CHECK_KINDS.has(check)) throw new Error("Each acceptance criterion needs a description and supported check type.");
    if (criterionIds.has(id)) throw new Error("Duplicate acceptance criterion ID: " + id);
    criterionIds.add(id);
    return { id, description, check, required: criterion?.required !== false };
  });

  const requirements = (Array.isArray(input.userRequirements) ? input.userRequirements : [])
    .map(item => clean(item, 1200)).filter(Boolean).slice(0, 200);
  if (!requirements.length) throw new Error("Original user requirements must be preserved in the project manifest.");

  return Object.freeze({
    schemaVersion: 1,
    projectId: clean(input.projectId, 100) || "prj_" + stableId(name + "\n" + requirements.join("\n")),
    name,
    kind,
    stack,
    userRequirements: requirements,
    files,
    acceptanceCriteria,
    optionalRecommendations: (Array.isArray(input.optionalRecommendations) ? input.optionalRecommendations : [])
      .map(item => clean(item, 800)).filter(Boolean).slice(0, 50),
    createdAt: clean(input.createdAt, 40) || new Date().toISOString()
  });
}

function evaluateProjectEvidence(manifest, evidence = {}) {
  const fileMap = new Map((Array.isArray(evidence.files) ? evidence.files : [])
    .filter(item => item && typeof item.path === "string")
    .map(item => [item.path.toLowerCase(), item]));
  const missingFiles = manifest.files
    .filter(file => file.required && !fileMap.has(file.path.toLowerCase()))
    .map(file => file.path);
  const emptyFiles = manifest.files
    .filter(file => file.required && fileMap.has(file.path.toLowerCase()) &&
      (fileMap.get(file.path.toLowerCase()).bytes === 0 || fileMap.get(file.path.toLowerCase()).contentPresent === false))
    .map(file => file.path);

  const records = Array.isArray(evidence.checks) ? evidence.checks : [];
  const byId = new Map();
  const duplicateChecks = [];
  for (const record of records) {
    const id = clean(record?.criterionId, 80);
    if (!id) continue;
    if (byId.has(id)) duplicateChecks.push(id);
    else byId.set(id, record);
  }
  const criteria = manifest.acceptanceCriteria.map(item => {
    const record = byId.get(item.id);
    const passed = record?.status === "passed" && clean(record?.evidence, 2000).length > 0;
    return { id: item.id, required: item.required, status: passed ? "passed" : record?.status === "blocked" ? "blocked" : "missing_or_unverified" };
  });
  const missingChecks = criteria.filter(item => item.required && item.status !== "passed").map(item => item.id);
  const unexpectedChecks = [...byId.keys()].filter(id => !manifest.acceptanceCriteria.some(item => item.id === id));
  const failedChecks = records.filter(item => item?.status === "failed").map(item => clean(item.criterionId, 80)).filter(Boolean);
  const blockers = [
    ...missingFiles.map(path => "missing_file:" + path),
    ...emptyFiles.map(path => "empty_file:" + path),
    ...missingChecks.map(id => "acceptance_not_verified:" + id),
    ...duplicateChecks.map(id => "duplicate_evidence:" + id),
    ...unexpectedChecks.map(id => "unexpected_evidence:" + id),
    ...failedChecks.map(id => "failed_check:" + id)
  ];
  return {
    verified: blockers.length === 0,
    status: blockers.length ? "blocked" : "verified",
    blockers,
    files: { required: manifest.files.filter(file => file.required).length, missing: missingFiles, empty: emptyFiles },
    criteria,
    summary: blockers.length
      ? "Project delivery is blocked until every required file and acceptance criterion has verifiable evidence."
      : "All required files and acceptance criteria have evidence."
  };
}

function buildImprovementSuggestions(manifest, suggestions = []) {
  const approved = new Set(manifest.optionalRecommendations.map(item => item.toLowerCase()));
  return suggestions.map((item, index) => {
    const description = clean(item?.description ?? item, 800);
    return {
      id: "REC-" + String(index + 1).padStart(3, "0"),
      description,
      category: clean(item?.category, 60) || "quality",
      isInUserScope: approved.has(description.toLowerCase()),
      requiresUserApproval: !approved.has(description.toLowerCase())
    };
  }).filter(item => item.description);
}

function canPreviewProject(manifest, evidence = {}) {
  const kind = manifest.kind;
  const hasIndex = manifest.files.some(file => file.path === "index.html");
  if (kind === "static_website" && hasIndex) {
    const check = evaluateProjectEvidence(manifest, evidence);
    return check.verified
      ? { ready: true, mode: "static_bundle", reason: "Required project evidence passed; serve the generated files from an isolated preview origin." }
      : { ready: false, mode: "unavailable", reason: "Preview is withheld until required files and checks are verified.", blockers: check.blockers };
  }
  const previewUrl = clean(evidence.previewUrl, 2000);
  let parsed;
  try { parsed = new URL(previewUrl); } catch { parsed = null; }
  if (parsed && parsed.protocol === "https:" && evidence.previewHealth === "healthy") {
    return { ready: true, mode: "isolated_runtime", previewUrl: parsed.toString(), reason: "An isolated runtime supplied a healthy HTTPS preview." };
  }
  return { ready: false, mode: "unavailable", reason: "This project type requires a healthy isolated runtime preview; source files alone are not a running application." };
}

module.exports = {
  PROJECT_KINDS, PROJECT_STATUSES, CHECK_KINDS,
  validateRelativePath, createProjectManifest,
  evaluateProjectEvidence, buildImprovementSuggestions, canPreviewProject
};
