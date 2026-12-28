"use strict";

const { cleanRelativePath } = require("./software-factory-repository-adapter");
const { buildSandbox, cleanupSandbox } = require("../capabilities/sandbox");

const MAX_PATCH_BYTES = 350000;
const MAX_PATCH_FILES = 100;
const HASH = /^[a-f0-9]{64}$/i;

function isSoftwareFactoryMetadata(metadata = {}) {
  return metadata.source === "irhcf_software_factory_request" || metadata.workspace === "build";
}

function parsePatchObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const patch = value.softwareFactoryPatch || value.result?.softwareFactoryPatch;
  return patch && typeof patch === "object" && !Array.isArray(patch) ? patch : null;
}

function extractSoftwareFactoryPatch(result = {}) {
  const direct = parsePatchObject(result);
  if (direct) return direct;
  const candidates = [result.response, result.answer, result.output, result.content, result.result?.output_text];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const fenced = candidate.match(/\`\`\`json\s+filename\s*=\s*["']?software-factory-patch\.json["']?\s*\r?\n([\s\S]*?)\r?\n\`\`\`/i);
    const raw = fenced?.[1] || (candidate.trim().startsWith("{") && candidate.trim().endsWith("}") ? candidate.trim() : "");
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      const patch = parsePatchObject(parsed) || (parsed.schemaVersion === 1 ? parsed : null);
      if (patch) return patch;
    } catch {}
  }
  return null;
}

function validatePatchShape(patch) {
  if (!patch || patch.schemaVersion !== 1 || !Array.isArray(patch.baseFiles) ||
      !Array.isArray(patch.changes) || patch.changes.length === 0 ||
      patch.baseFiles.length > MAX_PATCH_FILES || patch.changes.length > MAX_PATCH_FILES) {
    throw Object.assign(new Error("Structured patch manifest is missing or invalid."), { code: "SF_PATCH_MANIFEST_INVALID" });
  }
  const basePaths = new Set();
  const baseFiles = patch.baseFiles.map(item => {
    const path = cleanRelativePath(item?.path);
    if (basePaths.has(path)) throw Object.assign(new Error("Duplicate base path."), { code: "SF_PATCH_DUPLICATE_PATH" });
    basePaths.add(path);
    if (typeof item.sha256 !== "string" || !HASH.test(item.sha256)) {
      throw Object.assign(new Error("Every base file needs its inspected SHA-256 fingerprint."), { code: "SF_PATCH_BASE_HASH_REQUIRED" });
    }
    return { path, sha256: item.sha256.toLowerCase() };
  });
  const changedPaths = new Set();
  const changes = patch.changes.map(item => {
    const path = cleanRelativePath(item?.path);
    if (changedPaths.has(path)) throw Object.assign(new Error("Duplicate changed path."), { code: "SF_PATCH_DUPLICATE_PATH" });
    changedPaths.add(path);
    if (typeof item.content !== "string") {
      throw Object.assign(new Error("Every changed file must include complete text content."), { code: "SF_PATCH_CONTENT_REQUIRED" });
    }
    if (item.expectedSha256 !== null &&
        (typeof item.expectedSha256 !== "string" || !HASH.test(item.expectedSha256))) {
      throw Object.assign(new Error("Changed files need a SHA-256 expectation or explicit null for a new file."), { code: "SF_PATCH_EXPECTATION_INVALID" });
    }
    return {
      path,
      content: item.content,
      expectedSha256: item.expectedSha256 === null ? null : item.expectedSha256.toLowerCase()
    };
  });
  const baseByPath = new Map(baseFiles.map(item => [item.path, item.sha256]));
  for (const change of changes) {
    if (change.expectedSha256 !== null && baseByPath.get(change.path) !== change.expectedSha256) {
      throw Object.assign(new Error("Changed file must be included in baseFiles with the same inspected fingerprint."), { code: "SF_PATCH_BASE_BINDING_MISMATCH" });
    }
    if (change.expectedSha256 === null && baseByPath.has(change.path)) {
      throw Object.assign(new Error("A new file cannot also be declared as an existing base file."), { code: "SF_PATCH_NEW_FILE_CONFLICT" });
    }
  }
  return { schemaVersion: 1, baseFiles, changes };
}

function createSoftwareFactoryCandidateService({ repositoryAdapter, sandboxRunner = null } = {}) {
  if (!repositoryAdapter || typeof repositoryAdapter.stageCandidatePatch !== "function") {
    throw new Error("Software Factory candidate service requires a repository adapter.");
  }

  async function prepare({ taskId, metadata = {}, result = {}, signal = null } = {}) {
    if (!isSoftwareFactoryMetadata(metadata)) return null;
    if (signal?.aborted) {
      return { status: "cancelled", reason: "Task was cancelled before candidate staging.", productionRepositoryModified: false };
    }
    if (result?.success === false || result?.error || result?.result?.success === false) {
      return {
        status: "rejected",
        code: "SF_PATCH_AI_RESULT_FAILED",
        reason: "The AI execution result is marked failed; no candidate patch was staged.",
        productionRepositoryModified: false,
        sandboxExecuted: false,
        testsExecuted: false
      };
    }
    const patch = extractSoftwareFactoryPatch(result);
    if (!patch) {
      return {
        status: "not_provided",
        reason: "The AI response did not include the required structured software-factory-patch.json manifest.",
        productionRepositoryModified: false
      };
    }

    try {
      const normalized = validatePatchShape(patch);
      const artifactContent = JSON.stringify({ taskId: String(taskId), ...normalized }, null, 2) + "\n";
      const artifactBytes = Buffer.byteLength(artifactContent, "utf8");
      if (artifactBytes > MAX_PATCH_BYTES) {
        throw Object.assign(new Error("Structured candidate patch exceeds the durable artifact size limit."), { code: "SF_PATCH_ARTIFACT_TOO_LARGE" });
      }
      if (signal?.aborted) {
        return { status: "cancelled", reason: "Task was cancelled before candidate staging.", productionRepositoryModified: false };
      }
      const staged = await repositoryAdapter.stageCandidatePatch({
        taskId: String(taskId),
        baseFiles: normalized.baseFiles,
        changes: normalized.changes
      });
      if (signal?.aborted) {
        if (typeof repositoryAdapter.discardCandidate === "function") {
          await repositoryAdapter.discardCandidate(staged.workspaceId);
        }
        return { status: "cancelled", reason: "Task was cancelled during candidate staging; the temporary workspace was discarded.", productionRepositoryModified: false };
      }
      return {
        status: "staged_for_review",
        candidateId: staged.workspaceId,
        baseFileCount: staged.baseFileCount,
        changedFileCount: staged.changedFileCount,
        totalBytes: staged.totalBytes,
        files: staged.files.map(file => ({
          path: file.path,
          role: file.role,
          sha256: file.sha256,
          size: file.size
        })),
        productionRepositoryModified: false,
        sandboxExecuted: false,
        testsExecuted: false,
        artifact: {
          name: "irhcf-candidate-patch.json",
          mimeType: "application/json",
          content: artifactContent,
          bytes: artifactBytes,
          verified: true,
          verification: "Structured patch schema, source-root policy, base SHA-256 fingerprints and isolated candidate staging passed. No code execution or tests were performed."
        }
      };
    } catch (error) {
      return {
        status: "rejected",
        code: error?.code || "SF_CANDIDATE_REJECTED",
        reason: String(error?.message || "Candidate patch was rejected.").slice(0, 500),
        productionRepositoryModified: false,
        sandboxExecuted: false,
        testsExecuted: false
      };
    }
  }

  async function validate(candidate, { signal = null } = {}) {
    if (!candidate || candidate.status !== "staged_for_review" || !candidate.candidateId) {
      return { status: "not_applicable", sandboxAttempted: false, sandboxExecuted: false, testsExecuted: false };
    }
    if (signal?.aborted) {
      return { status: "cancelled", reason: "Task was cancelled before sandbox validation.", sandboxAttempted: false, sandboxExecuted: false, testsExecuted: false };
    }
    if (typeof repositoryAdapter.readCandidateFiles !== "function") {
      return { status: "blocked", code: "SF_CANDIDATE_READER_UNAVAILABLE", reason: "Candidate workspace reader is unavailable.", sandboxAttempted: false, sandboxExecuted: false, testsExecuted: false };
    }
    try {
      const files = await repositoryAdapter.readCandidateFiles(candidate.candidateId, candidate.files || []);
      let staticWorkspace;
      try {
        staticWorkspace = await buildSandbox({ files });
      } catch (error) {
        return {
          status: "static_failed",
          code: error?.code || "SF_STATIC_VALIDATION_FAILED",
          reason: String(error?.message || "Candidate static validation failed.").slice(0, 500),
          staticChecksExecuted: true, syntaxChecked: [], sandboxAttempted: false,
          sandboxExecuted: false, testsExecuted: false, sourceFileCount: files.length
        };
      }
      const syntaxChecked = staticWorkspace.syntaxChecked || [];
      const cleaned = await cleanupSandbox(staticWorkspace.root);
      if (!cleaned) {
        return {
          status: "blocked", code: "SF_STATIC_WORKSPACE_CLEANUP_FAILED",
          reason: "Static validation completed but its temporary workspace cleanup was not confirmed.",
          staticChecksExecuted: true, syntaxChecked, sandboxAttempted: false,
          sandboxExecuted: false, testsExecuted: false
        };
      }
      const jsTests = files.some(file => /\.(?:test|spec)\.(?:c|m)?js$/i.test(file.name));
      const pythonTests = files.some(file => /(^|\/)test_[^/]+\.py$/i.test(file.name) || /_test\.py$/i.test(file.name));
      const commands = [];
      if (jsTests) commands.push("node --test");
      if (pythonTests) commands.push("python -m unittest");
      if (typeof sandboxRunner !== "function") {
        return {
          status: "static_checks_passed_sandbox_blocked",
          code: "SF_ZERO_COST_SANDBOX_NOT_CONFIRMED",
          reason: syntaxChecked.length
            ? "Static path, size and JavaScript syntax checks passed for " + syntaxChecked.length + " file(s), but tests were not executed because no zero-cost sandbox is available."
            : "Static path and size checks passed, but no JavaScript files were available for syntax checking and tests were not executed because no zero-cost sandbox is available.",
          staticChecksExecuted: true, syntaxChecked,
          sandboxAttempted: false, sandboxExecuted: false, testsExecuted: false,
          sourceFileCount: files.length
        };
      }
      if (!commands.length) {
        return {
          status: "not_run",
          code: "SF_TEST_FILES_NOT_INCLUDED",
          reason: "Static checks passed, but the candidate does not include recognized JavaScript or Python test files; no test pass is claimed.",
          staticChecksExecuted: true, syntaxChecked,
          sandboxAttempted: false, sandboxExecuted: false, testsExecuted: false,
          sourceFileCount: files.length
        };
      }
      const results = [];
      for (const command of commands) {
        if (signal?.aborted) {
          return { status: "cancelled", reason: "Task was cancelled during sandbox validation.", staticChecksExecuted: true, syntaxChecked, sandboxAttempted: true, sandboxExecuted: results.length > 0, testsExecuted: results.length > 0, results };
        }
        let result;
        try {
          result = await sandboxRunner({
            files,
            command,
            timeoutMs: 120000
          });
        } catch (error) {
          return {
            status: "blocked",
            code: error?.code || "SF_SANDBOX_EXECUTION_UNAVAILABLE",
            reason: String(error?.message || "Sandbox runner failed.").slice(0, 500),
            staticChecksExecuted: true, syntaxChecked, sandboxAttempted: true, sandboxExecuted: false, testsExecuted: true, results
          };
        }
        const attested = result?.verification?.attestationVerifiedByClient === true &&
          result?.verification?.attestationProtocol === "hmac-sha256-v1" &&
          (result?.isolation === "hardened_container" || result?.isolation === "microvm") &&
          typeof result?.runnerId === "string" && result.runnerId.trim();
        if (!attested) {
          return {
            status: "blocked",
            code: "SF_SANDBOX_EVIDENCE_UNTRUSTED",
            reason: "Sandbox result lacks verified runner attestation, isolation type or traceable run ID.",
            staticChecksExecuted: true, syntaxChecked, sandboxAttempted: true, sandboxExecuted: true, testsExecuted: true, results
          };
        }
        results.push({
          command,
          passed: result.passed === true && result.exitCode === 0,
          exitCode: result.exitCode,
          durationMs: Number.isFinite(result.durationMs) ? result.durationMs : null,
          isolation: result.isolation,
          runnerId: result.runnerId,
          stdout: String(result.stdout || "").slice(0, 5000),
          stderr: String(result.stderr || "").slice(0, 5000)
        });
        if (result.passed !== true || result.exitCode !== 0) {
          const failure = results[results.length - 1];
          const diagnostic = String(failure.stderr || failure.stdout || "").trim().slice(0, 300);
          return {
            status: "failed",
            code: "SF_SANDBOX_TESTS_FAILED",
            reason: "Isolated candidate command " + command + " failed with exit code " + String(result.exitCode) +
              (diagnostic ? ": " + diagnostic : "."),
            sandboxAttempted: true, sandboxExecuted: true, testsExecuted: true, results
          };
        }
      }
      return {
        status: "passed",
        reason: "Static checks and all recognized candidate test suites passed in an attested isolated runner.",
        staticChecksExecuted: true, syntaxChecked,
        sandboxAttempted: true, sandboxExecuted: true, testsExecuted: true,
        sourceFileCount: files.length, results
      };
    } catch (error) {
      return {
        status: "blocked",
        code: error?.code || "SF_CANDIDATE_VALIDATION_FAILED",
        reason: String(error?.message || "Candidate validation could not be prepared.").slice(0, 500),
        staticChecksExecuted: false, syntaxChecked: [],
        sandboxAttempted: false, sandboxExecuted: false, testsExecuted: false
      };
    }
  }

  async function discard(candidateId) {
    if (!candidateId || typeof repositoryAdapter.discardCandidate !== "function") return false;
    return repositoryAdapter.discardCandidate(candidateId);
  }

  return Object.freeze({ prepare, validate, discard });
}

module.exports = {
  MAX_PATCH_BYTES,
  MAX_PATCH_FILES,
  isSoftwareFactoryMetadata,
  extractSoftwareFactoryPatch,
  validatePatchShape,
  createSoftwareFactoryCandidateService
};
