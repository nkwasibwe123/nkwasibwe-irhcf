"use strict";

const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const PORT = Math.max(1, Math.min(65535, Number(process.env.PORT) || 8080));
const TOKEN = process.env.IRHCF_SANDBOX_RUNNER_TOKEN || "";
const ATTESTATION_SECRET = process.env.IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET || "";
const RUNNER_EXECUTION_ENABLED =
  ["1", "true", "yes", "on"].includes(String(process.env.IRHCF_SANDBOX_EXECUTION_ENABLED || "false").trim().toLowerCase()) &&
  String(process.env.IRHCF_SANDBOX_ZERO_COST_CONFIRMED || "false").trim().toLowerCase() === "true";
const IMAGE = process.env.IRHCF_SANDBOX_IMAGE || "irhcf-sandbox:latest";
const MAX_TOTAL_FILE_BYTES = 5 * 1024 * 1024;
const MAX_BODY = MAX_TOTAL_FILE_BYTES + 512 * 1024;
const MAX_FILES = 100;
const MAX_FILE_BYTES = 500000;
const MAX_TIMEOUT_MS = 120000;
const MAX_CONCURRENT_RUNS = Math.max(1, Math.min(8, Number(process.env.IRHCF_SANDBOX_MAX_CONCURRENT_RUNS) || 2));
let activeRuns = 0;
let executionVerified = false;
const ALLOWED = new Set(["node --test", "python -m unittest"]);
const MAX_SEEN_REQUEST_IDS = 10000;
const seenRequestIds = new Map();

function send(res, status, data) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": body.length, "cache-control": "no-store" });
  res.end(body);
}
function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
function buildAttestationPayload(result) {
  return {
    protocolVersion: 2,
    requestId: String(result.requestId || "").slice(0, 36),
    passed: result.passed,
    exitCode: result.exitCode,
    stdout: String(result.stdout ?? "").replace(/\u0000/g, "").trim().slice(0, 20000),
    stderr: String(result.stderr ?? "").replace(/\u0000/g, "").trim().slice(0, 20000),
    durationMs: Number.isFinite(Number(result.durationMs)) ? Math.max(0, Number(result.durationMs)) : null,
    timedOut: result.timedOut === true,
    isolation: result.isolation === "microvm" || result.isolation === "hardened_container" ? result.isolation : "unverified",
    runnerId: String(result.runnerId ?? "").replace(/\u0000/g, "").trim().slice(0, 200) || null
  };
}
function signResult(result) {
  const payload = buildAttestationPayload(result);
  const attestation = crypto.createHmac("sha256", ATTESTATION_SECRET)
    .update(JSON.stringify(payload)).digest("hex");
  return { ...payload, attestation };
}
async function readBody(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error("Request too large"), { status: 413 });
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function validate(payload) {
  const allowedRequestKeys = new Set(["protocolVersion", "requestId", "command", "entry", "timeoutMs", "files"]);
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some(key => !allowedRequestKeys.has(key))) throw Object.assign(new Error("Unknown or invalid request fields"), { status: 400 });
  if (payload.protocolVersion !== 2 || !ALLOWED.has(payload.command) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(payload.requestId || ""))) throw Object.assign(new Error("Invalid protocol, request ID or command"), { status: 400 });
  if (!Array.isArray(payload.files) || payload.files.length < 1 || payload.files.length > MAX_FILES) throw Object.assign(new Error("Invalid file count"), { status: 400 });
  const seen = new Set();
  let totalBytes = 0;
  for (const file of payload.files) {
    if (!file || typeof file !== "object" || Array.isArray(file) || Object.keys(file).some(key => !["name", "content"].includes(key))) throw Object.assign(new Error("Unknown or invalid file fields"), { status: 400 });
    const name = String(file?.name || "");
    const parts = name.split("/");
    if (!name || name.includes("\\") ||
        parts.some(part => !part || part === "." || part === ".." ||
          !/^[A-Za-z0-9._-]+$/.test(part) || part.startsWith(".")) ||
        /(^|\/)(node_modules|\.git|\.env|\.secrets|secrets|credentials|private|coverage|dist|build)(\/|$)/i.test(name) ||
        /(^|\/)(id_rsa|.*\.(pem|key|p12|pfx))$/i.test(name) ||
        seen.has(name)) throw Object.assign(new Error("Unsafe or duplicate filename"), { status: 400 });
    if (typeof file.content !== "string") throw Object.assign(new Error("File content must be a string"), { status: 400 });
    const fileBytes = Buffer.byteLength(file.content, "utf8");
    if (fileBytes > MAX_FILE_BYTES) throw Object.assign(new Error("File too large"), { status: 413 });
    totalBytes += fileBytes;
    if (totalBytes > MAX_TOTAL_FILE_BYTES) throw Object.assign(new Error("Candidate source exceeds total byte limit"), { status: 413 });
    seen.add(name);
  }
  const timeoutMs = Math.max(1000, Math.min(MAX_TIMEOUT_MS, Number(payload.timeoutMs) || 30000));
  return { requestId: payload.requestId, files: payload.files, command: payload.command, timeoutMs };
}

function probeDocker(args, timeoutMs = 2500) {
  return new Promise(resolve => {
    let settled = false;
    let output = "";
    const child = spawn("docker", args, { stdio: ["ignore", "pipe", "ignore"], env: { PATH: process.env.PATH || "/usr/bin:/bin" } });
    const finish = ready => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ready && output.trim().length > 0);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(false);
    }, timeoutMs);
    child.stdout.on("data", chunk => {
      if (output.length < 1000) output += chunk.toString("utf8").slice(0, 1000 - output.length);
    });
    child.on("error", () => finish(false));
    child.on("close", code => finish(code === 0));
  });
}
async function checkDockerReady() {
  if (!RUNNER_EXECUTION_ENABLED) return false;
  const engine = await probeDocker(["info", "--format", "{{.ServerVersion}}"]);
  if (!engine) return false;
  return probeDocker(["image", "inspect", IMAGE, "--format", "{{.Id}}"]);
}

function runDockerCli(args, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH || "/usr/bin:/bin" } });
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new Error("Docker cleanup command exceeded its deadline."));
    }, timeoutMs);
    child.stdout.on("data", chunk => { if (stdout.length < 4000) stdout += chunk.toString("utf8").slice(0, 4000 - stdout.length); });
    child.stderr.on("data", chunk => { if (stderr.length < 2000) stderr += chunk.toString("utf8").slice(0, 2000 - stderr.length); });
    child.on("error", error => finish(error));
    child.on("close", code => {
      if (code !== 0) return finish(new Error("Docker cleanup command failed: " + stderr.slice(0, 500)));
      finish(null, { stdout, stderr });
    });
  });
}

async function terminateRunContainers(runnerId) {
  const listed = await runDockerCli(["ps", "-q", "--filter", "label=irhcf.run=" + runnerId]);
  const ids = listed.stdout.trim().split(/\s+/).filter(Boolean);
  for (const id of ids) {
    try {
      await runDockerCli(["kill", id]);
    } catch (error) {
      const remaining = await runDockerCli(["ps", "-q", "--filter", "id=" + id]);
      if (remaining.stdout.trim().split(/\s+/).includes(id)) throw error;
    }
  }
}

async function runDocker(payload) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-run-"));
  const runnerId = crypto.randomUUID();
  let timer; let timedOut = false; let cleanupConfirmed = true; let stdout = ""; let stderr = "";
  try {
    for (const file of payload.files) {
      const filePath = path.resolve(dir, file.name);
      const relative = path.relative(dir, filePath);
      if (!relative || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
        throw new Error("Sandbox file path escaped its temporary workspace.");
      }
      await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o755 });
      await fs.writeFile(filePath, file.content, { encoding: "utf8", mode: 0o644, flag: "wx" });
      try {
        await fs.chown(filePath, 65532, 65532);
      } catch (error) {
        if (!["EPERM", "EACCES"].includes(error?.code)) throw error;
        // Non-root test hosts may not chown. This unique disposable workspace
        // remains isolated and the unprivileged container still needs write access.
        await fs.chmod(filePath, 0o666);
      }
    }
    // This directory is a unique disposable workspace, not a host project path.
    // Match the unprivileged container UID so builds can write without making
    // the host-temp directory world-writable.
    // Chown nested directories too so the unprivileged test process can read them.
    const directories = new Set([dir]);
    for (const file of payload.files) {
      let current = path.dirname(path.resolve(dir, file.name));
      while (current !== dir && current.startsWith(dir + path.sep)) {
        directories.add(current);
        current = path.dirname(current);
      }
    }
    for (const directory of [...directories].sort((a, b) => b.length - a.length)) {
      try {
        await fs.chown(directory, 65532, 65532);
        await fs.chmod(directory, 0o755);
      } catch (error) {
        if (!["EPERM", "EACCES"].includes(error?.code)) throw error;
        await fs.chmod(directory, 0o777);
      }
    }
    try {
      await fs.chown(dir, 65532, 65532);
      await fs.chmod(dir, 0o755);
    } catch (error) {
      if (!["EPERM", "EACCES"].includes(error?.code)) throw error;
      await fs.chmod(dir, 0o777);
    }
    const args = [
      "run", "--rm", "--label", "irhcf.runner=true", "--label", "irhcf.run=" + runnerId,
      "--network=none", "--memory=256m", "--memory-swap=256m", "--cpus=1",
      "--pids-limit=64", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
      "--user=65532:65532", "--init", "--tmpfs=/tmp:rw,noexec,nosuid,size=16m",
      "--mount", "type=bind,src=" + dir + ",dst=/workspace",
      "--workdir=/workspace", IMAGE, "sh", "-lc", payload.command
    ];
    const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH || "/usr/bin:/bin" } });
    child.stdout.on("data", chunk => { if (stdout.length < 20000) stdout += chunk.toString("utf8").slice(0, 20000 - stdout.length); });
    child.stderr.on("data", chunk => { if (stderr.length < 20000) stderr += chunk.toString("utf8").slice(0, 20000 - stderr.length); });
    const started = Date.now();
    const outcome = await new Promise(resolve => {
      let done = false;
      const finish = value => { if (done) return; done = true; clearTimeout(timer); resolve(value); };
      timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
        // Do not report completion or delete the workspace until the daemon
        // confirms the labeled container has stopped.
        terminateRunContainers(runnerId).then(() => finish({ exitCode: 124 })).catch(error => {
          cleanupConfirmed = false;
          stderr += "\nContainer termination unconfirmed: " + String(error.message || error).slice(0, 500);
          finish({ exitCode: 124 });
        });
      }, payload.timeoutMs);
      child.on("error", error => { if (!timedOut) { stderr += String(error.message).slice(0, 1000); finish({ exitCode: 127 }); } });
      child.on("close", code => { if (!timedOut) finish({ exitCode: Number.isInteger(code) ? code : 1 }); });
    });
    if (!cleanupConfirmed) {
      throw Object.assign(new Error("Docker container termination could not be confirmed; the workspace was retained for operator cleanup."), { code: "RUNNER_CLEANUP_UNCONFIRMED" });
    }
    return { protocolVersion: 2, requestId: payload.requestId, passed: outcome.exitCode === 0 && !timedOut, exitCode: outcome.exitCode, stdout, stderr, durationMs: Date.now() - started, timedOut, isolation: "hardened_container", runnerId };
  } finally {
    if (cleanupConfirmed) {
      await fs.chmod(dir, 0o755).catch(() => {});
      await fs.rm(dir, { recursive: true, force: true });
    } else {
      process.stderr.write("[irhcf-runner] retained workspace after unconfirmed container cleanup: " + dir + "\n");
    }
  }
}
const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    const credentialsReady = Boolean(TOKEN && ATTESTATION_SECRET.length >= 32 && RUNNER_EXECUTION_ENABLED);
    const dockerReady = credentialsReady ? await checkDockerReady() : false;
    const ready = credentialsReady && dockerReady && executionVerified;
    const reason = !credentialsReady
      ? "Runner token, separate 32-character attestation secret, execution enablement and explicit zero-cost confirmation are required."
      : !dockerReady ? "Docker engine or the configured sandbox image is unavailable."
      : !executionVerified ? "Docker control plane is reachable; a completed isolated container execution has not yet been verified." : null;
    return send(res, 200, { ok: true, ready, controlPlaneReady: credentialsReady && dockerReady, executionVerified, executionEnabled: credentialsReady, runner: "irhcf-sandbox-runner", attestationProtocol: "hmac-sha256-v2", reason });
  }
  if (req.method !== "POST" || req.url !== "/v1/execute") return send(res, 404, { error: "not_found" });
  if (!TOKEN || ATTESTATION_SECRET.length < 32) return send(res, 503, { error: "runner_authentication_or_attestation_not_configured" });
  if (!safeEqual((req.headers.authorization || "").replace(/^Bearer\s+/i, ""), TOKEN)) return send(res, 401, { error: "unauthorized" });
  if (!RUNNER_EXECUTION_ENABLED) return send(res, 403, { error: "sandbox_execution_disabled" });
  if (activeRuns >= MAX_CONCURRENT_RUNS) return send(res, 429, { error: "runner_at_capacity", retryAfterSeconds: 5 });
  // Reserve capacity before any awaited Docker probe so concurrent requests
  // cannot all pass the capacity check and fan out unbounded daemon probes.
  activeRuns += 1;
  let payload;
  let requestId = "";
  try {
    if (!await checkDockerReady()) return send(res, 503, { error: "sandbox_engine_or_image_unavailable" });
    const rawPayload = await readBody(req);
    requestId = String(rawPayload?.requestId || "").slice(0, 36);
    payload = validate(rawPayload);
    if (seenRequestIds.has(payload.requestId)) {
      throw Object.assign(new Error("Duplicate request ID; refusing to execute the same job twice."), { status: 409 });
    }
    seenRequestIds.set(payload.requestId, Date.now());
    while (seenRequestIds.size > MAX_SEEN_REQUEST_IDS) {
      seenRequestIds.delete(seenRequestIds.keys().next().value);
    }
    const result = await runDocker(payload);
    if (result.isolation === "hardened_container" && result.runnerId && Number.isInteger(result.exitCode)) executionVerified = true;
    // Sign successful and failed executions alike; the client must verify the
    // exact bounded output before treating any test result as evidence.
    return send(res, 200, signResult(result));
  } catch (error) {
    if (error?.code === "RUNNER_CLEANUP_UNCONFIRMED") executionVerified = false;
    const failure = { protocolVersion: 2, requestId, passed: false, exitCode: null, stdout: "", stderr: String(error.message || error).slice(0, 2000), durationMs: 0, timedOut: false, isolation: "unverified", runnerId: null };
    return send(res, error.status || 500, ATTESTATION_SECRET.length >= 32 ? signResult(failure) : failure);
  } finally {
    activeRuns = Math.max(0, activeRuns - 1);
  }
});
server.requestTimeout = 30000;
server.headersTimeout = 15000;
server.keepAliveTimeout = 5000;
if ((!TOKEN || ATTESTATION_SECRET.length < 32 || !RUNNER_EXECUTION_ENABLED) && process.env.NODE_ENV === "production") console.error("FATAL: runner token, separate 32-character attestation secret, execution enablement and explicit zero-cost confirmation are required in production.");
server.listen(PORT, "0.0.0.0", () => console.log("IRHCF sandbox runner listening on " + PORT));
process.on("SIGTERM", () => server.close(() => process.exit(0)));
process.on("SIGINT", () => server.close(() => process.exit(0)));
