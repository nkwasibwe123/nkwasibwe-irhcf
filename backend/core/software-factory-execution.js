"use strict";

const MAX_FILES = 100;
const MAX_FILE_BYTES = 500000;
const COMMANDS = Object.freeze({
  test: "npm test",
  build: "npm run build",
  nodeTest: "node --test"
});

function selectProjectChecks(files) {
  const byName = new Map((Array.isArray(files) ? files : [])
    .filter(file => file && typeof file.name === "string" && typeof file.content === "string")
    .map(file => [file.name, file]));
  const checks = [];
  const packageFile = byName.get("package.json");
  if (packageFile) {
    try {
      const manifest = JSON.parse(packageFile.content);
      if (typeof manifest.scripts?.test === "string" && manifest.scripts.test.trim()) {
        checks.push({ kind: "test", command: COMMANDS.test });
      }
      if (typeof manifest.scripts?.build === "string" && manifest.scripts.build.trim()) {
        checks.push({ kind: "build", command: COMMANDS.build });
      }
    } catch {
      return { checks: [], error: "package.json is invalid JSON." };
    }
  }
  const hasNodeTests = [...byName.keys()].some(name => /(?:^|\.)(?:test|spec)\.(?:cjs|mjs|js)$/.test(name));
  if (!checks.some(item => item.kind === "test") && hasNodeTests) {
    checks.push({ kind: "test", command: COMMANDS.nodeTest });
  }
  return { checks, error: null };
}

async function executeProjectChecks({ files, runCommand } = {}) {
  if (!Array.isArray(files) || files.length < 1 || files.length > MAX_FILES) {
    return { status: "blocked", checks: [], reason: "The project file set is empty or exceeds the runner limit." };
  }
  const seenNames = new Set();
  for (const file of files) {
    const name = typeof file?.name === "string" ? file.name : "";
    const segments = name.split("/");
    const safePath = name.length > 0 && name.length <= 240 &&
      !name.startsWith("/") && !name.includes(String.fromCharCode(92)) && !/^[A-Za-z]:/.test(name) &&
      segments.every(segment => /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(segment) &&
        segment !== "." && segment !== ".." && !segment.startsWith(".") &&
        !["node_modules", ".git"].includes(segment.toLowerCase()));
    const normalizedName = name.toLowerCase();
    if (!file || !safePath || typeof file.content !== "string" ||
        Buffer.byteLength(file.content, "utf8") > MAX_FILE_BYTES || seenNames.has(normalizedName)) {
      return { status: "blocked", checks: [], reason: "A project file violates the isolated-runner file contract (unsafe path, oversized, or duplicate name)." };
    }
    seenNames.add(normalizedName);
  }
  const selected = selectProjectChecks(files);
  if (selected.error) return { status: "failed", checks: [], reason: selected.error };
  if (!selected.checks.length) {
    return { status: "not_run", checks: [], reason: "No declared test or build command was found; static artifact checks are not runtime tests." };
  }
  if (typeof runCommand !== "function") {
    return { status: "blocked", checks: [], reason: "The isolated execution adapter is unavailable." };
  }
  const results = [];
  for (const check of selected.checks) {
    try {
      const result = await runCommand({
        files,
        command: check.command,
        timeoutMs: 120000
      });
      results.push({
        kind: check.kind,
        command: check.command,
        status: result?.passed === true ? "passed" : "failed",
        exitCode: Number.isInteger(result?.exitCode) ? result.exitCode : null,
        durationMs: Number.isFinite(Number(result?.durationMs)) ? Number(result.durationMs) : null,
        stdout: String(result?.stdout || "").slice(0, 4000),
        stderr: String(result?.stderr || "").slice(0, 4000),
        isolation: result?.isolation === "hardened_container" || result?.isolation === "microvm" ? result.isolation : "unverified"
      });
    } catch (error) {
      results.push({
        kind: check.kind,
        command: check.command,
        status: "blocked",
        code: String(error?.code || "SANDBOX_EXECUTION_FAILED").slice(0, 100),
        reason: String(error?.message || error).slice(0, 1000)
      });
      break;
    }
  }
  const status = results.some(item => item.status === "failed") ? "failed"
    : results.some(item => item.status === "blocked") ? "blocked"
    : results.every(item => item.status === "passed") ? "passed" : "not_run";
  return { status, checks: results, reason: status === "passed" ? "All declared project checks passed in the configured isolated runner." : "One or more project checks did not pass; inspect the recorded evidence." };
}

module.exports = { selectProjectChecks, executeProjectChecks };
