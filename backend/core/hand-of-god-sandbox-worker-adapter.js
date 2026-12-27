"use strict";

const { runIsolatedCommand } = require("../capabilities/sandbox-runner");

/**
 * Converts an authorized specialist work item into a constrained sandbox job.
 * The injected planner is trusted application code, not user-controlled shell.
 * The sandbox client enforces its configured zero-spend and runner gates.
 */
function createSandboxWorkerAdapter({ prepareSandboxJob, runCommand = runIsolatedCommand, evidenceRepository } = {}) {
  if (typeof prepareSandboxJob !== "function") {
    throw new TypeError("A trusted sandbox job planner is required");
  }
  if (typeof runCommand !== "function") {
    throw new TypeError("A sandbox command runner is required");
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
    if (!job || !Array.isArray(job.files) || typeof job.command !== "string") {
      throw new Error("Trusted sandbox job planner returned an invalid job");
    }

    const result = await runCommand({
      files: job.files,
      command: job.command,
      entry: job.entry || null,
      timeoutMs: job.timeoutMs
    });
    if (!result || result.passed !== true || !Number.isInteger(result.exitCode) || result.exitCode !== 0) {
      throw new Error("Isolated sandbox job did not pass: " + String(result?.stderr || "execution failed").slice(0, 500));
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
    let evidenceRef = "sandbox-runner:" + result.runnerId;
    if (evidenceRepository) {
      if (typeof evidenceRepository.recordSandboxResult !== "function") {
        throw new TypeError("Execution evidence repository must expose recordSandboxResult()");
      }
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
    }
    return { output, evidenceRef };
  }

  return Object.freeze({ runPart });
}

module.exports = { createSandboxWorkerAdapter };
