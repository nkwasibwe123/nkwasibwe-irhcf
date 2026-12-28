"use strict";

const { validateFiles } = require("../capabilities/sandbox");
const { runIsolatedCommand, ALLOWED_COMMANDS, MAX_TIMEOUT_MS } = require("../capabilities/sandbox-runner");

/**
 * Converts an authorized specialist work item into a constrained sandbox job.
 * The injected planner is trusted application code, not user-controlled shell.
 * The sandbox client enforces its configured zero-spend and runner gates.
 */
function createSandboxWorkerAdapter({ prepareSandboxJob, runCommand = runIsolatedCommand, sandboxOrchestrator = null, evidenceRepository } = {}) {
  if (typeof prepareSandboxJob !== "function") {
    throw new TypeError("A trusted sandbox job planner is required");
  }
  if (typeof runCommand !== "function") {
    throw new TypeError("A sandbox command runner is required");
  }
  if (sandboxOrchestrator && typeof sandboxOrchestrator.run !== "function") {
    throw new TypeError("Sandbox orchestrator must expose run()");
  }

  async function runPart(input = {}) {
    if (!input.part || typeof input.part !== "object" ||
        typeof input.part.partId !== "string" ||
        typeof input.workerId !== "string" ||
        typeof input.planId !== "string") {
      throw new TypeError("A complete authorized work part is required");
    }
    if (!input.authorization || input.authorization.allowed !== true ||
        typeof input.authorization.grantId !== "string") {
      throw new Error("A current owner-consent authorization is required before sandbox dispatch");
    }

    const job = await prepareSandboxJob({
      planId: input.planId,
      part: input.part,
      workerId: input.workerId,
      authorization: input.authorization
    });
    if (!job || typeof job !== "object" || Array.isArray(job)) {
      throw new Error("Trusted sandbox job planner returned an invalid job");
    }
    const allowedJobKeys = new Set(["files", "command", "entry", "timeoutMs"]);
    if (Object.keys(job).some(key => !allowedJobKeys.has(key))) {
      throw new Error("Trusted sandbox job planner returned unsupported job fields");
    }
    validateFiles(job.files, job.entry || null);
    if (!ALLOWED_COMMANDS.includes(job.command)) {
      throw Object.assign(new Error("Sandbox command is not in the approved command allowlist"), {
        code: "SANDBOX_COMMAND_NOT_ALLOWED"
      });
    }
    const timeoutMs = job.timeoutMs === undefined ? 30000 : job.timeoutMs;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > MAX_TIMEOUT_MS) {
      throw new RangeError("Sandbox timeout is outside the approved range");
    }
    if (!evidenceRepository || typeof evidenceRepository.recordSandboxResult !== "function") {
      throw Object.assign(new Error("HAND OF GOD requires a durable execution evidence repository before sandbox dispatch."), {
        code: "HAND_OF_GOD_EVIDENCE_REPOSITORY_UNAVAILABLE"
      });
    }

    let result;
    if (sandboxOrchestrator) {
      const profile = job.command === "node --test" ? "node_tests" : "python_tests";
      const outcome = await sandboxOrchestrator.run({
        profile,
        files: job.files,
        entry: job.entry || null,
        timeoutMs
      });
      if (outcome?.status !== "passed") {
        throw Object.assign(
          new Error("HAND OF GOD sandbox job " + String(outcome?.status || "unknown") + ": " + String(outcome?.reason || "execution was not verified").slice(0, 400)),
          { code: outcome?.code || "HAND_OF_GOD_SANDBOX_NOT_PASSED", executionOutcome: outcome?.executionOutcome || "not_verified" }
        );
      }
      result = {
        passed: true,
        exitCode: outcome.exitCode,
        timedOut: outcome.timedOut === true,
        stdout: outcome.stdout,
        stderr: outcome.stderr,
        durationMs: outcome.durationMs,
        isolation: outcome.isolation,
        runnerId: outcome.runnerId,
        verification: {
          attestationVerifiedByClient: outcome.attestationVerified === true,
          attestationProtocol: "hmac-sha256-v2"
        }
      };
    } else {
      result = await runCommand({
        files: job.files,
        command: job.command,
        entry: job.entry || null,
        timeoutMs
      });
    }
    if (!result || result.passed !== true || !Number.isInteger(result.exitCode) || result.exitCode !== 0) {
      throw new Error("Isolated sandbox job did not pass: " + String(result?.stderr || "execution failed").slice(0, 500));
    }
    if (result.verification?.attestationVerifiedByClient !== true || result.verification?.attestationProtocol !== "hmac-sha256-v2") {
      throw new Error("Sandbox runner result lacks a verified cryptographic attestation");
    }
    if (result.isolation !== "hardened_container" && result.isolation !== "microvm") {
      throw new Error("Sandbox isolation was not reported; refusing to accept the result");
    }
    if (typeof result.runnerId !== "string" || !result.runnerId.trim()) {
      throw new Error("Sandbox runner did not return a traceable run identifier");
    }

    const output = {
        passed: true,
        exitCode: result.exitCode,
        stdout: String(result.stdout || "").slice(0, 20000),
        stderr: String(result.stderr || "").slice(0, 20000),
        durationMs: Number.isFinite(result.durationMs) ? result.durationMs : null,
        isolation: result.isolation,
        runnerId: result.runnerId
      };
    const evidenceRef = "sandbox-runner:" + result.runnerId;
    const evidence = await evidenceRepository.recordSandboxResult({
      taskId: input.taskId || input.planId,
      partId: input.part.partId,
      workerId: input.workerId,
      grantId: input.authorization.grantId,
      ...output
    });
    if (!evidence || evidence.evidence_ref !== evidenceRef) {
      throw new Error("Sandbox execution evidence was not durably recorded");
    }
    return { output, evidenceRef, grantId:input.authorization.grantId };
  }

  return Object.freeze({ runPart });
}

module.exports = { createSandboxWorkerAdapter };
