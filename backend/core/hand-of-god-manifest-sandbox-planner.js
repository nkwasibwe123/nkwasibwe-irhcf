"use strict";

// A deliberately narrow adapter between HAND OF GOD work parts and the
// existing isolated runner. The resolver is trusted application code and
// receives identifiers/capabilities only: never the user's free-form prompt.
// It must select a reviewed, deterministic job template.
const { validateFiles } = require("../capabilities/sandbox");
const { ALLOWED_COMMANDS, MAX_TIMEOUT_MS } = require("../capabilities/sandbox-runner");

const MAX_FILES = 100;
const MAX_FILE_BYTES = 500000;
const MAX_TOTAL_FILE_BYTES = 5000000;
const ALLOWED_KEYS = new Set(["files", "command", "entry", "timeoutMs"]);

function createManifestSandboxPlanner({ resolveTemplate } = {}) {
  if (typeof resolveTemplate !== "function") {
    throw new TypeError("A trusted deterministic template resolver is required");
  }

  return async function prepareSandboxJob({ planId, part, workerId, authorization } = {}) {
    if (!part || typeof part !== "object" || !Array.isArray(part.requiredCapabilities)) {
      throw new TypeError("A structured HAND OF GOD part is required");
    }
    if (!authorization || authorization.allowed !== true ||
        typeof authorization.grantId !== "string" || !authorization.grantId.trim()) {
      throw new Error("Current owner consent is required before preparing a sandbox job");
    }

    const templateContext = Object.freeze({
      planId: String(planId || ""),
      partId: String(part.partId || ""),
      title: String(part.title || "").slice(0, 180),
      taskBrief: typeof part.instruction === "string" ? part.instruction.slice(0, 8000) : "",
      departmentId: part.departmentId || null,
      requiredCapabilities: Object.freeze([...part.requiredCapabilities]),
      requiredOutputs: Object.freeze([...(part.requiredOutputs || [])]),
      workerId: String(workerId || "")
    });
    if (!templateContext.planId || !templateContext.partId || !templateContext.workerId) {
      throw new TypeError("Plan, part and worker identifiers are required");
    }

    const manifest = await resolveTemplate(templateContext);
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
      throw new TypeError("Trusted template resolver returned no manifest");
    }
    for (const key of Object.keys(manifest)) {
      if (!ALLOWED_KEYS.has(key)) throw new TypeError("Sandbox manifest contains an unsupported field");
    }
    if (!Array.isArray(manifest.files) || manifest.files.length < 1 || manifest.files.length > MAX_FILES) {
      throw new RangeError("Sandbox manifest file count is outside the allowed range");
    }
    let totalBytes = 0;
    const files = manifest.files.map((file) => {
      if (!file || typeof file !== "object" || typeof file.name !== "string" ||
          typeof file.content !== "string") {
        throw new TypeError("Sandbox files must contain string names and contents");
      }
      const bytes = Buffer.byteLength(file.content, "utf8");
      if (bytes > MAX_FILE_BYTES) throw new RangeError("Sandbox file exceeds the size limit");
      totalBytes += bytes;
      if (totalBytes > MAX_TOTAL_FILE_BYTES) throw new RangeError("Sandbox manifest exceeds the total size limit");
      return Object.freeze({ name: file.name, content: file.content });
    });
    validateFiles(files, manifest.entry || null);

    if (!ALLOWED_COMMANDS.includes(manifest.command)) {
      const error = new Error("Sandbox command is not in the approved command allowlist");
      error.code = "SANDBOX_COMMAND_NOT_ALLOWED";
      throw error;
    }
    const timeoutMs = manifest.timeoutMs === undefined ? 30000 : manifest.timeoutMs;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > MAX_TIMEOUT_MS) {
      throw new RangeError("Sandbox timeout must be between 1000ms and the runner maximum");
    }
    if (manifest.entry !== undefined && manifest.entry !== null && typeof manifest.entry !== "string") {
      throw new TypeError("Sandbox entry must be a string");
    }
    return Object.freeze({
      files: Object.freeze(files),
      command: manifest.command,
      entry: manifest.entry || null,
      timeoutMs
    });
  };
}

module.exports = { createManifestSandboxPlanner };
