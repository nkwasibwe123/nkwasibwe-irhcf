"use strict";

const crypto = require("node:crypto");
const { validateFiles } = require("./sandbox");

const PROTOCOL_VERSION = 2;
const ATTESTATION_PROTOCOL = "hmac-sha256-v2";
const MAX_TIMEOUT_MS = 120000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const ALLOWED_COMMANDS = Object.freeze([
  "node --test",
  "python -m unittest"
]);

function isSandboxExecutionEnabled(env = process.env) {
  const explicitlyEnabled = ["1", "true", "yes", "on"].includes(
    String(env.IRHCF_SANDBOX_EXECUTION_ENABLED || "false").trim().toLowerCase()
  );
  const zeroCostConfirmed = String(env.IRHCF_SANDBOX_ZERO_COST_CONFIRMED || "false").trim().toLowerCase() === "true";
  // The current platform spend ceiling is zero. A runner must not execute
  // merely because an endpoint/token exists or an enable flag was toggled.
  return explicitlyEnabled && zeroCostConfirmed;
}

function getRequestDeadlineMs(timeoutMs) {
  const boundedTimeout = Math.max(1000, Math.min(MAX_TIMEOUT_MS, Number(timeoutMs) || 30000));
  // Cover VM provisioning/readiness, guest execution and confirmed termination.
  return Math.min(300000, boundedTimeout + 180000);
}

function cleanText(value, max = 2000) {
  return String(value ?? "").replace(/\u0000/g, "").trim().slice(0, max);
}

function getRunnerConfig(env = process.env) {
  const endpoint = cleanText(env.IRHCF_SANDBOX_RUNNER_URL, 1000);
  const token = cleanText(env.IRHCF_SANDBOX_RUNNER_TOKEN, 4000);
  const attestationSecret = cleanText(env.IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET, 4000);
  if (!endpoint || !token || attestationSecret.length < 32) {
    return { configured: false, endpoint: null };
  }

  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw Object.assign(new Error("Sandbox runner URL is invalid."), { code: "SANDBOX_RUNNER_URL_INVALID" });
  }

  const localDevelopment = env.NODE_ENV !== "production" &&
    ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !localDevelopment) {
    throw Object.assign(new Error("Sandbox runner must use HTTPS outside local development."), { code: "SANDBOX_RUNNER_HTTPS_REQUIRED" });
  }
  if (parsed.username || parsed.password || parsed.hash) {
    throw Object.assign(new Error("Sandbox runner URL must not contain credentials or a fragment."), { code: "SANDBOX_RUNNER_URL_INVALID" });
  }
  return {
    configured: true,
    endpoint: parsed.toString().replace(/\/$/, ""),
    token,
    attestationSecret
  };
}

function buildAttestationPayload(result) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    requestId: cleanText(result.requestId, 36),
    passed: result.passed,
    exitCode: result.exitCode,
    stdout: cleanText(result.stdout, 20000),
    stderr: cleanText(result.stderr, 20000),
    durationMs: Number.isFinite(Number(result.durationMs)) ? Math.max(0, Number(result.durationMs)) : null,
    timedOut: result.timedOut === true,
    isolation: result.isolation === "microvm" || result.isolation === "hardened_container"
      ? result.isolation : "unverified",
    runnerId: cleanText(result.runnerId, 200) || null
  };
}

function verifyRunnerAttestation(result, secret) {
  if (typeof result?.attestation !== "string" || !/^[a-f0-9]{64}$/i.test(result.attestation)) return false;
  const expected = crypto.createHmac("sha256", secret)
    .update(JSON.stringify(buildAttestationPayload(result)))
    .digest();
  const supplied = Buffer.from(result.attestation, "hex");
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

async function checkSandboxRunner({ env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 4000 } = {}) {
  const config = getRunnerConfig(env);
  const backendExecutionEnabled = isSandboxExecutionEnabled(env);
  if (!config.configured) return { configured: false, healthEndpointReachable: false, backendExecutionEnabled, runnerExecutionEnabled: false, executionEnabled: false, ready: false, controlPlaneReady: false, executionVerified: false, reason: "Sandbox runner URL, bearer token and 32-character attestation secret are required." };
  if (typeof fetchImpl !== "function") return { configured: true, healthEndpointReachable: false, backendExecutionEnabled, runnerExecutionEnabled: false, executionEnabled: false, ready: false, controlPlaneReady: false, executionVerified: false, reason: "Fetch is unavailable." };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(500, Math.min(10000, Number(timeoutMs) || 4000)));
  if (typeof timer.unref === "function") timer.unref();
  try {
    const response = await fetchImpl(config.endpoint + "/health", {
      method: "GET", headers: { accept: "application/json" }, redirect: "error", signal: controller.signal
    });
    if (!response?.ok) return { configured: true, healthEndpointReachable: false, backendExecutionEnabled, runnerExecutionEnabled: false, executionEnabled: false, ready: false, controlPlaneReady: false, executionVerified: false, reason: "Sandbox health endpoint returned HTTP " + (response?.status || "unknown") + "." };
    const payload = await response.json();
    const runnerExecutionEnabled = payload?.executionEnabled === true;
    const executionEnabled = backendExecutionEnabled && runnerExecutionEnabled;
    const ready = executionEnabled && payload?.ok === true && payload?.ready === true &&
      payload?.controlPlaneReady === true && payload?.executionVerified === true &&
      payload?.runner === "irhcf-sandbox-runner" &&
      payload?.attestationProtocol === ATTESTATION_PROTOCOL;
    const reason = !backendExecutionEnabled
      ? "Sandbox execution is disabled by the zero-spend budget policy."
      : cleanText(payload?.reason, 300) || (ready ? null : "Sandbox runner is live but not execution-ready.");
    return {
      configured: true, healthEndpointReachable: true, backendExecutionEnabled,
      runnerExecutionEnabled, executionEnabled, ready,
      controlPlaneReady: payload?.controlPlaneReady === true,
      executionVerified: payload?.executionVerified === true,
      reason
    };
  } catch (error) {
    return { configured: true, healthEndpointReachable: false, backendExecutionEnabled, runnerExecutionEnabled: false, executionEnabled: false, ready: false, controlPlaneReady: false, executionVerified: false, reason: String(error?.message || error).slice(0, 300) };
  } finally {
    clearTimeout(timer);
  }
}

async function runIsolatedCommand({ files, command, entry = null, timeoutMs = 30000, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  validateFiles(files, entry);
  const normalizedCommand = cleanText(command, 100);
  if (!ALLOWED_COMMANDS.includes(normalizedCommand)) {
    throw Object.assign(new Error("Sandbox command is not in the approved command allowlist."), { code: "SANDBOX_COMMAND_NOT_ALLOWED" });
  }
  const config = getRunnerConfig(env);
  if (!config.configured) {
    throw Object.assign(new Error("Isolated execution requires runner URL, bearer token and a separate 32-character attestation secret."), { code: "SANDBOX_RUNNER_NOT_CONFIGURED" });
  }
  if (!isSandboxExecutionEnabled(env)) {
    throw Object.assign(new Error("Sandbox execution is disabled by the zero-spend budget policy."), { code: "SANDBOX_EXECUTION_DISABLED" });
  }
  if (typeof fetchImpl !== "function") {
    throw Object.assign(new Error("Fetch is unavailable for the sandbox runner."), { code: "SANDBOX_RUNNER_FETCH_UNAVAILABLE" });
  }

  const boundedTimeout = Math.max(1000, Math.min(MAX_TIMEOUT_MS, Number(timeoutMs) || 30000));
  const controller = new AbortController();
  // The runner needs bounded time to provision a disposable VM, wait for readiness,
  // execute the guest command and confirm cleanup. Do not abandon it at the guest
  // command deadline or create an orphaned billable workload.
  const requestDeadlineMs = getRequestDeadlineMs(boundedTimeout);
  const timer = setTimeout(() => controller.abort(), requestDeadlineMs);
  const requestId = crypto.randomUUID();
  if (typeof timer.unref === "function") timer.unref();
  try {
    const response = await fetchImpl(config.endpoint + "/v1/execute", {
      method: "POST",
      headers: {
        authorization: "Bearer " + config.token,
        "content-type": "application/json",
        accept: "application/json"
      },
      body: JSON.stringify({
        protocolVersion: PROTOCOL_VERSION, requestId, command: normalizedCommand, entry: entry || null,
        timeoutMs: boundedTimeout,
        files: files.map(file => ({ name: file.name, content: String(file.content || "") }))
      }),
      signal: controller.signal,
      redirect: "error"
    });
    if (!response || !response.ok) {
      throw Object.assign(new Error("Isolated runner returned HTTP " + (response?.status || "unknown") + "."), {
        code: "SANDBOX_RUNNER_HTTP_ERROR", status: response?.status || null
      });
    }
    const raw = await response.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_RESPONSE_BYTES) {
      throw Object.assign(new Error("Isolated runner response exceeded the size limit."), { code: "SANDBOX_RUNNER_RESPONSE_TOO_LARGE" });
    }
    let result;
    try { result = JSON.parse(raw); }
    catch { throw Object.assign(new Error("Isolated runner returned invalid JSON."), { code: "SANDBOX_RUNNER_INVALID_RESPONSE" }); }
    if (result?.protocolVersion !== PROTOCOL_VERSION || result?.requestId !== requestId || typeof result?.passed !== "boolean") {
      throw Object.assign(new Error("Isolated runner response did not match the request-bound protocol."), { code: "SANDBOX_RUNNER_INVALID_RESPONSE" });
    }
    if (!verifyRunnerAttestation(result, config.attestationSecret)) {
      throw Object.assign(new Error("Sandbox runner attestation is missing or invalid; isolation and output are not trusted."), {
        code: "SANDBOX_RUNNER_ATTESTATION_INVALID"
      });
    }
    const payload = buildAttestationPayload(result);
    return {
      ...payload,
      verification: { attestationVerifiedByClient: true, attestationProtocol: ATTESTATION_PROTOCOL }
    };
  } catch (error) {
    if (error?.name === "AbortError") {
      throw Object.assign(new Error("Isolated execution exceeded its deadline."), { code: "SANDBOX_RUNNER_TIMEOUT" });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  PROTOCOL_VERSION, ATTESTATION_PROTOCOL, MAX_TIMEOUT_MS, MAX_RESPONSE_BYTES, ALLOWED_COMMANDS,
  isSandboxExecutionEnabled, getRunnerConfig, checkSandboxRunner,
  getRequestDeadlineMs, buildAttestationPayload, verifyRunnerAttestation, runIsolatedCommand
};
