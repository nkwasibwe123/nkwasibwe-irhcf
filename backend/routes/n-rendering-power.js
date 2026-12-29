"use strict";

const express = require("express");
const { randomUUID } = require("node:crypto");
const { domainToASCII } = require("node:url");
const { encryptJson, decryptJson } = require("../core/secure-credentials");

const API_BASE = "https://api.render.com/v1";
const RESOURCE_PATHS = Object.freeze({
  services: "/services",
  postgres: "/postgres",
  keyValue: "/key-value",
  envGroups: "/env-groups",
  projects: "/projects",
  workflows: "/workflows",
  disks: "/disks",
  blueprints: "/blueprints",
  buildSources: "/build-sources",
  webhooks: "/webhooks",
  registryCredentials: "/registrycredentials",
  notificationOverrides: "/notification-settings/overrides",
  sandboxes: "/sandboxes",
  sandboxGroups: "/sandbox-groups"
});
const SECRET_KEY_PATTERN = /api.?key|\bauth(?:entication|orization|token|header)?\b|credential|password|secret|token|connection.?string|connection.?info|private.?key|envvars|secretfiles|database.?url|redis.?url|command|script|sql|query|response.?body/i;
const URL_FIELD_PATTERN = /(?:url|uri|repo|endpoint)$/i;

function sanitize(value) {
  if (Array.isArray(value)) return value.map(sanitize);
  if (!value || typeof value !== "object") return value;
  const result = {};
  for (const [key, child] of Object.entries(value)) {
    if (SECRET_KEY_PATTERN.test(key)) continue;
    if (URL_FIELD_PATTERN.test(key) && typeof child === "string") {
      try { result[key] = new URL(child).origin; } catch (_) { result[key] = "[REDACTED_URL]"; }
      continue;
    }
    result[key] = sanitize(child);
  }
  return result;
}

function redactLogText(value) {
  return String(value)
    .replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/gi, "[REDACTED PEM]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|secret|authorization|private[_-]?key|database[_-]?url|redis[_-]?url)\s*[:=]\s*)(["']?)[^\s"'&,;]+/gi, "$1[REDACTED]")
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[REDACTED_URL]")
    .replace(/([?&](?:token|key|secret|password|signature)=)[^&#\s]+/gi, "$1[REDACTED]");
}

function isSafeLocalRulePath(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") ||
      value.length > 1024 || /[?#\r\n\\]/.test(value)) return false;
  let decoded;
  try { decoded = decodeURIComponent(value); } catch (_) { return false; }
  return !decoded.startsWith("//") && !decoded.includes("\\") &&
    !/[\u0000-\u001f]/.test(decoded) && !decoded.split("/").includes("..");
}

function sanitizeLogs(value, key = "") {
  if (Array.isArray(value)) return value.map(item => sanitizeLogs(item));
  if (typeof value === "string") return redactLogText(value);
  if (!value || typeof value !== "object") return value;
  const result = {};
  for (const [childKey, child] of Object.entries(value)) {
    if (SECRET_KEY_PATTERN.test(childKey)) continue;
    result[childKey] = sanitizeLogs(child, childKey);
  }
  return result;
}

function unwrapRows(value, key) {
  if (!Array.isArray(value)) return [];
  return value.map(item => item && typeof item === "object" ? (item[key] || item) : item);
}

function createNRenderingPowerRouter({
  pool,
  authenticateToken,
  ownerUserId = "",
  ownerDbUserId = "",
  fetchImpl = globalThis.fetch
} = {}) {
  if (!pool?.query || typeof authenticateToken !== "function" || typeof fetchImpl !== "function") {
    throw new Error("N rendering power requires a database, authentication middleware and fetch.");
  }
  const router = express.Router();
  const configuredOwnerId = String(ownerUserId || "").trim();
  const configuredOwnerDbUserId = String(ownerDbUserId || "").trim();
  let schemaPromise = null;

  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = pool.query(`
        CREATE TABLE IF NOT EXISTS irhcf_n_rendering_power_connections (
          owner_user_id TEXT PRIMARY KEY,
          encrypted_credentials TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          workspace_name TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS irhcf_n_rendering_power_action_audit (
          id TEXT PRIMARY KEY,
          owner_user_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          resource_type TEXT NOT NULL,
          resource_id TEXT NOT NULL,
          action TEXT NOT NULL,
          outcome TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `).catch(error => {
        schemaPromise = null;
        throw error;
      });
    }
    return schemaPromise;
  }

  async function getConnection(userId) {
    await ensureSchema();
    const result = await pool.query(
      "SELECT encrypted_credentials, workspace_id, workspace_name FROM irhcf_n_rendering_power_connections WHERE owner_user_id = $1 LIMIT 1",
      [userId]
    );
    const row = result?.rows?.[0];
    if (!row) return null;
    const credentials = decryptJson(row.encrypted_credentials);
    if (!credentials || typeof credentials.apiKey !== "string") throw new Error("Stored provider credentials are invalid.");
    return { ...credentials, workspaceId: row.workspace_id, workspaceName: row.workspace_name };
  }

  async function renderList(apiKey, path, workspaceId, itemKey, extraParams = {}) {
    const items = [];
    let cursor = "";
    let pages = 0;
    do {
      const params = new URLSearchParams({ ownerId: workspaceId, limit: "100", ...extraParams });
      if (cursor) params.set("cursor", cursor);
      const data = await renderRequest(apiKey, path + "?" + params.toString());
      items.push(...unwrapRows(data, itemKey));
      const last = Array.isArray(data) ? data[data.length - 1] : null;
      cursor = typeof last?.cursor === "string" ? last.cursor : "";
      pages += 1;
    } while (cursor && pages < 10);
    return { available: true, items: items.map(sanitize), truncated: Boolean(cursor) };
  }

  async function renderRequest(apiKey, path, { method = "GET", body } = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetchImpl(API_BASE + path, {
        method,
        redirect: "error",
        headers: {
          Accept: "application/json",
          Authorization: "Bearer " + apiKey,
          ...(body === undefined || (typeof FormData !== "undefined" && body instanceof FormData) ? {} : { "Content-Type": "application/json" })
        },
        ...(body === undefined ? {} : { body: typeof FormData !== "undefined" && body instanceof FormData ? body : JSON.stringify(body) }),
        signal: controller.signal
      });
      const raw = await response.text();
      let data = null;
      try { data = raw ? JSON.parse(raw) : null; } catch (_) { data = null; }
      if (!response.ok) {
        const error = new Error(
          response.status === 401 ? "Render rejected the API key." :
          response.status === 403 ? "The API key lacks permission for this resource." :
          response.status === 429 ? "Render API rate limit reached. Try again later." :
          "Render API request failed (" + response.status + ")."
        );
        error.status = response.status;
        error.code = response.status === 401 ? "RENDER_AUTH_FAILED" :
          response.status === 403 ? "RENDER_PERMISSION_DENIED" :
          response.status === 429 ? "RENDER_RATE_LIMITED" : "RENDER_API_ERROR";
        throw error;
      }
      return data;
    } finally {
      clearTimeout(timeout);
    }
  }

  router.use(authenticateToken, async (req, res, next) => {
    res.set("Cache-Control", "no-store, max-age=0");
    res.set("Pragma", "no-cache");
    // The external Owner identity and internal users.id are distinct namespaces.
    // Require both to be configured, then authorize the authenticated DB principal.
    if (!configuredOwnerId || !configuredOwnerDbUserId ||
        String(req.user?.id || "") !== configuredOwnerDbUserId) {
      return res.status(403).json({
        success: false,
        code: "N_RENDERING_POWER_OWNER_ONLY",
        error: "Only the authenticated platform owner may manage this Render connection."
      });
    }
    try {
      await ensureSchema();
      return next();
    } catch (_) {
      return res.status(503).json({
        success: false,
        code: "N_RENDERING_POWER_STORAGE_UNAVAILABLE",
        error: "Secure cloud-connection storage is unavailable."
      });
    }
  });

  router.get("/status", async (req, res) => {
    try {
      const connection = await getConnection(String(req.user.id));
      return res.json({
        success: true,
        connected: Boolean(connection),
        workspace: connection ? { id: connection.workspaceId, name: connection.workspaceName } : null,
        credentialEncryptionReady: Boolean(process.env.IRHCF_CREDENTIALS_KEY),
        billableDomainChangesEnabled: process.env.IRHCF_N_RENDERING_POWER_ALLOW_BILLABLE_DOMAIN_CHANGES === "true",
        paidOperationsEnabled: process.env.IRHCF_N_RENDERING_POWER_ALLOW_PAID_OPERATIONS === "true"
      });
    } catch (error) {
      return res.status(503).json({ success: false, code: error.code || "N_RENDERING_POWER_STATUS_FAILED", error: "Could not read secure Render connection status." });
    }
  });

  router.post("/workspaces", async (req, res) => {
    const apiKey = typeof req.body?.apiKey === "string" ? req.body.apiKey.trim() : "";
    if (apiKey.length < 20 || apiKey.length > 5000 || /[\r\n]/.test(apiKey)) {
      return res.status(400).json({ success: false, code: "INVALID_RENDER_API_KEY", error: "Enter a valid Render API key." });
    }
    try {
      const ownersResponse = await renderRequest(apiKey, "/owners?limit=100");
      const workspaces = unwrapRows(ownersResponse, "owner")
        .filter(item => item?.id)
        .map(item => ({ id: String(item.id), name: String(item.name || "Render workspace") }));
      return res.json({ success: true, workspaces });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_WORKSPACE_LOOKUP_FAILED", error: String(error.message || "Could not verify Render API key.").slice(0, 220) });
    }
  });

  router.post("/connect", async (req, res) => {
    const apiKey = typeof req.body?.apiKey === "string" ? req.body.apiKey.trim() : "";
    const requestedWorkspaceId = typeof req.body?.workspaceId === "string" ? req.body.workspaceId.trim() : "";
    if (apiKey.length < 20 || apiKey.length > 5000 || /[\r\n]/.test(apiKey)) {
      return res.status(400).json({ success: false, code: "INVALID_RENDER_API_KEY", error: "Enter a valid Render API key." });
    }
    if (!process.env.IRHCF_CREDENTIALS_KEY) {
      return res.status(503).json({ success: false, code: "CREDENTIAL_KEY_MISSING", error: "Secure credential encryption is not configured on this server. No key was saved." });
    }
    try {
      const ownersResponse = await renderRequest(apiKey, "/owners?limit=100");
      const owners = unwrapRows(ownersResponse, "owner");
      const safeWorkspaces = owners
        .filter(item => item?.id)
        .map(item => ({ id: String(item.id), name: String(item.name || "Render workspace") }));
      if (!requestedWorkspaceId) {
        return res.status(409).json({
          success: false,
          code: "RENDER_WORKSPACE_SELECTION_REQUIRED",
          error: "Choose the Render workspace to connect. No credentials were saved.",
          workspaces: safeWorkspaces
        });
      }
      const workspace = owners.find(item => String(item?.id || "") === requestedWorkspaceId);
      if (!workspace?.id) {
        return res.status(403).json({ success: false, code: "RENDER_WORKSPACE_NOT_AVAILABLE", error: "The API key did not expose the requested Render workspace." });
      }
      const encrypted = encryptJson({ apiKey });
      await pool.query(
        `INSERT INTO irhcf_n_rendering_power_connections
          (owner_user_id, encrypted_credentials, workspace_id, workspace_name, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (owner_user_id) DO UPDATE SET
           encrypted_credentials = EXCLUDED.encrypted_credentials,
           workspace_id = EXCLUDED.workspace_id,
           workspace_name = EXCLUDED.workspace_name,
           updated_at = NOW()`,
        [String(req.user.id), encrypted, String(workspace.id), String(workspace.name || "Render workspace")]
      );
      return res.json({ success: true, connected: true, workspace: { id: workspace.id, name: workspace.name || "Render workspace" } });
    } catch (error) {
      const status = error.status || (error.code === "CREDENTIAL_KEY_MISSING" ? 503 : 502);
      return res.status(status).json({ success: false, code: error.code || "RENDER_CONNECTION_FAILED", error: String(error.message || "Render connection failed.").slice(0, 220) });
    }
  });

  router.delete("/connect", async (req, res) => {
    try {
      await pool.query("DELETE FROM irhcf_n_rendering_power_connections WHERE owner_user_id = $1", [String(req.user.id)]);
      return res.json({ success: true, connected: false });
    } catch (_) {
      return res.status(503).json({ success: false, code: "RENDER_DISCONNECT_FAILED", error: "Could not remove the saved connection." });
    }
  });

  router.get("/inventory", async (req, res) => {
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const resources = await Promise.all(Object.entries(RESOURCE_PATHS).map(async ([key, path]) => {
        try {
          const itemKey = key === "postgres" ? "postgres" : key === "keyValue" ? "keyValue" :
            key === "envGroups" ? "envGroup" : key === "workflows" ? "workflow" :
            key === "disks" ? "disk" :
            key === "projects" ? "project" : key === "blueprints" ? "blueprint" :
            key === "buildSources" ? "buildSource" : key === "dedicatedIPs" ? "dedicatedIP" :
            key === "webhooks" ? "webhook" : key === "registryCredentials" ? "registryCredential" :
            key === "notificationOverrides" ? "notificationOverride" :
            key === "sandboxes" ? "sandbox" : key === "sandboxGroups" ? "sandboxGroup" : "service";
          return [key, await renderList(connection.apiKey, path, connection.workspaceId, itemKey)];
        } catch (error) {
          return [key, { available: false, items: [], truncated: false, code: error.code || "RESOURCE_UNAVAILABLE", message: String(error.message || "Unavailable").slice(0, 180) }];
        }
      }));
      const result = Object.fromEntries(resources);
      for (const [key, path, itemKey] of [
        ["dedicatedIPs", "/dedicated-ips", null],
        ["maintenance", "/maintenance", "maintenance"]
      ]) {
        try {
          const data = await renderRequest(connection.apiKey, path + "?ownerId=" + encodeURIComponent(connection.workspaceId));
          const rows = Array.isArray(data) ? data : [];
          result[key] = { available: true, items: rows.map(item => sanitize(itemKey ? item?.[itemKey] || item : item)), truncated: false };
        } catch (error) {
          result[key] = { available: false, items: [], truncated: false, code: error.code || "RESOURCE_UNAVAILABLE", message: String(error.message || "Unavailable").slice(0, 180) };
        }
      }
      try {
        const notificationSettings = await renderRequest(connection.apiKey,
          "/notification-settings/owners/" + encodeURIComponent(connection.workspaceId));
        result.notificationSettings = { available: true, items: [sanitize(notificationSettings)], truncated: false };
      } catch (error) {
        result.notificationSettings = { available: false, items: [], truncated: false, code: error.code || "RESOURCE_UNAVAILABLE", message: String(error.message || "Unavailable").slice(0, 180) };
      }
      if (result.sandboxes?.available) {
        result.sandboxes.items = result.sandboxes.items.map(item => ({
          id: item?.id || null, name: item?.name || null, status: item?.status || null,
          sandboxGroupId: item?.sandboxGroupId || item?.groupId || null,
          buildId: item?.buildId || null, snapshotId: item?.snapshotId || null,
          region: item?.region || null, createdAt: item?.createdAt || null,
          updatedAt: item?.updatedAt || null, expiresAt: item?.expiresAt || null
        }));
      }
      if (result.sandboxGroups?.available) {
        result.sandboxGroups.items = result.sandboxGroups.items.map(item => ({
          id: item?.id || null, name: item?.name || null, region: item?.region || null,
          isDefault: item?.isDefault === true, environmentId: item?.environmentId || null,
          concurrencyLimit: item?.concurrencyLimit ?? null,
          createdAt: item?.createdAt || null, updatedAt: item?.updatedAt || null
        }));
      }
      if (result.webhooks?.available) {
        result.webhooks.items = result.webhooks.items.map(item => {
          let urlHost = null;
          try { urlHost = new URL(item?.url).hostname || null; } catch (_) {}
          return {
            id: item?.id || null,
            name: item?.name || null,
            enabled: item?.enabled === true,
            eventFilter: Array.isArray(item?.eventFilter) ? item.eventFilter : [],
            urlHost
          };
        });
      }
      const projectRows = result.projects?.items || [];
      const environmentProjectRows = await Promise.all(projectRows.slice(0, 20).filter(project => project?.id).map(async project => {
        try {
          return await renderList(connection.apiKey, "/environments", connection.workspaceId, "environment", { projectId: project.id });
        } catch (_) { return { available: false, items: [], truncated: false }; }
      }));
      const environmentItems = environmentProjectRows.flatMap(group => group.items || []);
      result.environments = {
        available: environmentProjectRows.length === 0 || environmentProjectRows.some(group => group.available),
        items: environmentItems,
        truncated: projectRows.length > 20 || environmentProjectRows.some(group => group.truncated)
      };
      const total = Object.values(result).reduce((sum, item) => sum + item.items.length, 0);
      return res.json({
        success: true,
        provider: "render",
        workspace: { id: connection.workspaceId, name: connection.workspaceName },
        fetchedAt: new Date().toISOString(),
        totalResources: total,
        resources: result
      });
    } catch (error) {
      return res.status(error.code === "RENDER_AUTH_FAILED" ? 401 : 503).json({
        success: false,
        code: error.code || "RENDER_INVENTORY_FAILED",
        error: String(error.message || "Could not load Render inventory.").slice(0, 220)
      });
    }
  });

  router.post("/blueprints/validate", async (req, res) => {
    const yaml = typeof req.body?.yaml === "string" ? req.body.yaml : "";
    if (!yaml.trim() || Buffer.byteLength(yaml, "utf8") > 8 * 1024 * 1024) {
      return res.status(400).json({ success: false, code: "INVALID_BLUEPRINT_SIZE", error: "Provide a non-empty render.yaml file no larger than 8 MB." });
    }
    if (typeof FormData === "undefined" || typeof Blob === "undefined") {
      return res.status(503).json({ success: false, code: "MULTIPART_UNAVAILABLE", error: "This server runtime does not support secure Blueprint validation uploads." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const form = new FormData();
      form.append("ownerId", connection.workspaceId);
      form.append("file", new Blob([yaml], { type: "application/yaml" }), "render.yaml");
      const result = await renderRequest(connection.apiKey, "/blueprints/validate", { method: "POST", body: form });
      return res.json({ success: true, validation: sanitize(result) });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_BLUEPRINT_VALIDATION_FAILED", error: String(error.message || "Blueprint validation failed.").slice(0, 220) });
    }
  });

  router.get("/automation/runs", async (req, res) => {
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const endpoints = [
        ["tasks", "/tasks?ownerId=" + encodeURIComponent(connection.workspaceId) + "&limit=50"],
        ["flows", "/flows?ownerId=" + encodeURIComponent(connection.workspaceId) + "&limit=50"],
        ["taskRuns", "/task-runs?ownerId=" + encodeURIComponent(connection.workspaceId) + "&limit=50"],
        ["flowRuns", "/flow-runs?ownerId=" + encodeURIComponent(connection.workspaceId) + "&limit=50"]
      ];
      const results = await Promise.all(endpoints.map(async ([key, path]) => {
        try {
          const data = await renderRequest(connection.apiKey, path);
          const rows = unwrapRows(data, key === "tasks" ? "task" : key === "flows" ? "flow" : key === "taskRuns" ? "taskRun" : "flowRun");
          return [key, rows.map(item => ({
            id: item.id || null,
            name: item.name || null,
            slug: item.slug || null,
            status: item.status || null,
            workflowId: item.workflowId || null,
            taskId: item.taskId || null,
            flowId: item.flowId || null,
            workflowVersionId: item.workflowVersionId || null,
            createdAt: item.createdAt || null,
            startedAt: item.startedAt || null,
            completedAt: item.completedAt || null,
            attemptsCount: Array.isArray(item.attempts) ? item.attempts.length : undefined
          }))];
        } catch (error) {
          return [key, { unavailable: true, code: error.code || "RESOURCE_UNAVAILABLE" }];
        }
      }));
      return res.json({ success: true, fetchedAt: new Date().toISOString(), automation: Object.fromEntries(results) });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_AUTOMATION_RUNS_FAILED", error: String(error.message || "Could not load workflow run history.").slice(0, 220) });
    }
  });

  router.put("/env-group/:envGroupId/env-vars/:envVarKey", async (req, res) => {
    const envGroupId = String(req.params.envGroupId || "");
    const key = String(req.params.envVarKey || "");
    const value = req.body?.value;
    if (!/^evg-[a-z0-9]{10,40}$/i.test(envGroupId)) {
      return res.status(400).json({ success: false, code: "INVALID_ENV_GROUP_ID", error: "Invalid environment group ID." });
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key)) {
      return res.status(400).json({ success: false, code: "INVALID_ENV_VAR_KEY", error: "Invalid environment variable key." });
    }
    if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > 16384) {
      return res.status(400).json({ success: false, code: "INVALID_ENV_VAR_VALUE", error: "Provide a text value no larger than 16 KB." });
    }
    const confirmation = String(req.body?.confirmation || "");
    if (confirmation !== "CONFIRM UPDATE ENV GROUP " + envGroupId + " " + key) {
      return res.status(428).json({ success: false, code: "EXPLICIT_CONFIRMATION_REQUIRED", error: "Type the exact environment group update confirmation phrase." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const response = await renderRequest(connection.apiKey, "/env-groups/" + encodeURIComponent(envGroupId));
      const group = response?.envGroup || response;
      if (!group || String(group.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "ENV_GROUP_NOT_IN_CONNECTED_WORKSPACE", error: "Environment group was not found in the connected workspace." });
      }
      await recordActionAudit({
        ownerUserId: String(req.user.id), workspaceId: connection.workspaceId,
        resourceId: envGroupId, resourceType: "environment_group", action: "env_group_update:" + key, outcome: "requested"
      });
      const result = await renderRequest(connection.apiKey,
        "/env-groups/" + encodeURIComponent(envGroupId) + "/env-vars/" + encodeURIComponent(key),
        { method: "PUT", body: { value } }
      );
      let auditStatus = "complete";
      try {
        await recordActionAudit({
          ownerUserId: String(req.user.id), workspaceId: connection.workspaceId,
          resourceId: envGroupId, resourceType: "environment_group", action: "env_group_update:" + key, outcome: "accepted"
        });
      } catch (_) { auditStatus = "pending_reconciliation"; }
      return res.json({
        success: true, envGroupId, key, valueExposed: false, auditStatus,
        message: "Render accepted the environment group variable update. The value was not stored by IRHCF or returned to the browser."
      });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_ENV_GROUP_UPDATE_FAILED", error: String(error.message || "Could not update environment group variable.").slice(0, 220) });
    }
  });

  router.get("/env-group/:envGroupId/configuration", async (req, res) => {
    const envGroupId = String(req.params.envGroupId || "");
    if (!/^evg-[a-z0-9]{10,40}$/i.test(envGroupId)) {
      return res.status(400).json({ success: false, code: "INVALID_ENV_GROUP_ID", error: "Invalid environment group ID." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const response = await renderRequest(connection.apiKey, "/env-groups/" + encodeURIComponent(envGroupId));
      const group = response?.envGroup || response;
      if (!group || String(group.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "ENV_GROUP_NOT_IN_CONNECTED_WORKSPACE", error: "Environment group was not found in the connected workspace." });
      }
      const envVars = Array.isArray(group.envVars) ? group.envVars.map(item => ({
        key: item.key || null,
        valueConfigured: typeof item.value === "string" && item.value.length > 0,
        generateValue: Boolean(item.generateValue)
      })) : [];
      const secretFiles = Array.isArray(group.secretFiles) ? group.secretFiles.map(item => ({
        name: item.name || null,
        createdAt: item.createdAt || null,
        updatedAt: item.updatedAt || null
      })) : [];
      const serviceLinks = Array.isArray(group.serviceLinks) ? group.serviceLinks.map(item => ({
        id: item.id || null, name: item.name || null, type: item.type || null, environmentId: item.environmentId || null
      })) : [];
      return res.json({
        success: true, envGroup: { id: group.id, name: group.name || null, serviceLinks },
        envVars, secretFiles, valuesExposed: false, secretFileContentsExposed: false
      });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_ENV_GROUP_CONFIGURATION_FAILED", error: String(error.message || "Could not inspect environment group configuration.").slice(0, 220) });
    }
  });

  router.get("/postgres/:postgresId/backups", async (req, res) => {
    const postgresId = String(req.params.postgresId || "");
    if (!/^dpg-[a-z0-9]{10,40}$/i.test(postgresId)) {
      return res.status(400).json({ success: false, code: "INVALID_POSTGRES_ID", error: "Invalid Postgres resource ID." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const database = await renderRequest(connection.apiKey, "/postgres/" + encodeURIComponent(postgresId));
      if (String((database?.postgres || database)?.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "POSTGRES_NOT_IN_CONNECTED_WORKSPACE", error: "Database was not found in the connected workspace." });
      }
      const [exportsResponse, recovery] = await Promise.all([
        renderRequest(connection.apiKey, "/postgres/" + encodeURIComponent(postgresId) + "/export"),
        renderRequest(connection.apiKey, "/postgres/" + encodeURIComponent(postgresId) + "/recovery")
      ]);
      const exports = Array.isArray(exportsResponse) ? exportsResponse.map(item => ({
        id: item.id || null,
        createdAt: item.createdAt || null,
        downloadAvailable: Boolean(item.url)
      })) : [];
      return res.json({ success: true, postgresId, exports, recovery: sanitize(recovery) });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_POSTGRES_BACKUPS_FAILED", error: String(error.message || "Could not load Postgres backup information.").slice(0, 220) });
    }
  });

  router.get("/postgres/:postgresId/diagnostics", async (req, res) => {
    const postgresId = String(req.params.postgresId || "");
    if (!/^dpg-[a-z0-9]{10,40}$/i.test(postgresId)) {
      return res.status(400).json({ success: false, code: "INVALID_POSTGRES_ID", error: "Invalid Postgres resource ID." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const databaseResponse = await renderRequest(connection.apiKey, "/postgres/" + encodeURIComponent(postgresId));
      const database = databaseResponse?.postgres || databaseResponse;
      if (!database || String(database.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "POSTGRES_NOT_IN_CONNECTED_WORKSPACE", error: "Database was not found in the connected workspace." });
      }
      const base = "/postgres/" + encodeURIComponent(postgresId) + "/query/";
      const endpoints = [
        ["processes", "processes"],
        ["topQueries", "top-queries"],
        ["sizes", "sizes"],
        ["tableScans", "table-scans"]
      ];
      const entries = await Promise.all(endpoints.map(async ([key, suffix]) => {
        try {
          const data = await renderRequest(connection.apiKey, base + suffix);
          if (key === "processes") {
            const rows = Array.isArray(data?.processes) ? data.processes : [];
            return [key, rows.map(item => ({
              pid: item.pid ?? null, databaseName: item.databaseName || null,
              username: item.username || null, applicationName: item.applicationName || null,
              backendStart: item.backendStart || null, queryStart: item.queryStart || null,
              state: item.state || null, waitEvent: item.waitEvent || null,
              waitEventType: item.waitEventType || null, duration: item.duration ?? null,
              isLeader: item.isLeader ?? null
            }))];
          }
          if (key === "topQueries") {
            const rows = Array.isArray(data?.topQueries) ? data.topQueries : [];
            return [key, rows.map(item => ({
              queryId: item.queryId || null, calls: item.calls ?? null,
              totalTimeMs: item.totalTimeMs ?? null, meanTimeMs: item.meanTimeMs ?? null,
              minTimeMs: item.minTimeMs ?? null, maxTimeMs: item.maxTimeMs ?? null,
              rows: item.rows ?? null
            }))];
          }
          if (key === "sizes") return [key, Array.isArray(data?.sizes) ? data.sizes : []];
          return [key, Array.isArray(data?.tableScans) ? data.tableScans : []];
        } catch (error) {
          return [key, { unavailable: true, code: error.code || "DIAGNOSTIC_UNAVAILABLE" }];
        }
      }));
      return res.json({ success: true, postgresId, fetchedAt: new Date().toISOString(), diagnostics: Object.fromEntries(entries), sqlTextExposed: false, clientAddressesExposed: false });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_POSTGRES_DIAGNOSTICS_FAILED", error: String(error.message || "Could not load Postgres diagnostics.").slice(0, 220) });
    }
  });

  router.get("/disk/:diskId/snapshots", async (req, res) => {
    const diskId = String(req.params.diskId || "");
    if (!/^dsk-[a-z0-9]{10,40}$/i.test(diskId)) {
      return res.status(400).json({ success: false, code: "INVALID_DISK_ID", error: "Invalid disk resource ID." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const disk = await renderRequest(connection.apiKey, "/disks/" + encodeURIComponent(diskId));
      if (String((disk?.disk || disk)?.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "DISK_NOT_IN_CONNECTED_WORKSPACE", error: "Disk was not found in the connected workspace." });
      }
      const snapshotsResponse = await renderRequest(connection.apiKey, "/disks/" + encodeURIComponent(diskId) + "/snapshots");
      const snapshots = Array.isArray(snapshotsResponse) ? snapshotsResponse.map(item => ({
        id: item.id || null,
        createdAt: item.createdAt || null,
        sizeGB: item.sizeGB ?? null,
        restoreAvailable: Boolean(item.key || item.snapshotKey)
      })) : [];
      return res.json({ success: true, diskId, snapshots });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_DISK_SNAPSHOTS_FAILED", error: String(error.message || "Could not load disk snapshots.").slice(0, 220) });
    }
  });

  router.get("/service/:serviceId", async (req, res) => {
    const serviceId = String(req.params.serviceId || "");
    if (!/^srv-[a-z0-9]{10,40}$/i.test(serviceId)) {
      return res.status(400).json({ success: false, code: "INVALID_SERVICE_ID", error: "Invalid Render service ID." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const service = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId));
      const resource = service?.service || service;
      if (!resource || String(resource.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "SERVICE_NOT_IN_CONNECTED_WORKSPACE", error: "Service was not found in the connected workspace." });
      }
      return res.json({ success: true, service: sanitize(resource) });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_SERVICE_FAILED", error: String(error.message || "Could not load service details.").slice(0, 220) });
    }
  });

  router.get("/service/:serviceId/runtime-details", async (req, res) => {
    const serviceId = String(req.params.serviceId || "");
    if (!/^srv-[a-z0-9]{10,40}$/i.test(serviceId)) {
      return res.status(400).json({ success: false, code: "INVALID_SERVICE_ID", error: "Invalid Render service ID." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const serviceResponse = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId));
      const service = serviceResponse?.service || serviceResponse;
      if (!service || String(service.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "SERVICE_NOT_IN_CONNECTED_WORKSPACE", error: "Service was not found in the connected workspace." });
      }
      const requests = [
        ["instances", "/services/" + encodeURIComponent(serviceId) + "/instances"],
        ["outboundIPs", "/services/" + encodeURIComponent(serviceId) + "/outbound-ips"],
        ["jobs", "/services/" + encodeURIComponent(serviceId) + "/jobs?limit=20"]
      ];
      const entries = await Promise.all(requests.map(async ([key, path]) => {
        try {
          const data = await renderRequest(connection.apiKey, path);
          if (key === "instances") {
            return [key, unwrapRows(data, "instance").map(item => ({
              id: item.id || null, status: item.status || null,
              region: item.region || null, createdAt: item.createdAt || null,
              startedAt: item.startedAt || null, updatedAt: item.updatedAt || null
            }))];
          }
          if (key === "outboundIPs") {
            const source = data?.outboundIPs || data?.ips || data;
            return [key, Array.isArray(source) ? source : []];
          }
          return [key, unwrapRows(data, "job").map(item => ({
            id: item.id || null, status: item.status || null,
            createdAt: item.createdAt || null, startedAt: item.startedAt || null,
            finishedAt: item.finishedAt || null, planId: item.planId || null
          }))];
        } catch (error) {
          return [key, { unavailable: true, code: error.code || "RESOURCE_UNAVAILABLE" }];
        }
      }));
      return res.json({ success: true, serviceId, fetchedAt: new Date().toISOString(), runtime: Object.fromEntries(entries) });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_SERVICE_RUNTIME_DETAILS_FAILED", error: String(error.message || "Could not load service runtime details.").slice(0, 220) });
    }
  });

  router.get("/build-source/:buildSourceId/configuration", async (req, res) => {
    const buildSourceId = String(req.params.buildSourceId || "");
    if (!/^[a-z0-9-]{6,64}$/i.test(buildSourceId)) {
      return res.status(400).json({ success: false, code: "INVALID_BUILD_SOURCE_ID", error: "Invalid Render build source ID." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const response = await renderRequest(connection.apiKey, "/build-sources/" + encodeURIComponent(buildSourceId));
      const source = response?.buildSource || response;
      if (!source || String(source.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "BUILD_SOURCE_NOT_IN_CONNECTED_WORKSPACE", error: "Build source was not found in the connected workspace." });
      }
      const git = source.git || {};
      let repoHost = null;
      try { repoHost = new URL(git.repoUrl || "").hostname || null; } catch (_) {}
      const envVars = Array.isArray(source.envVars) ? source.envVars.map(item => ({
        key: item.key || null, valueConfigured: typeof item.value === "string" && item.value.length > 0
      })) : [];
      const secretFiles = Array.isArray(source.secretFiles) ? source.secretFiles.map(item => ({
        name: item.name || null, createdAt: item.createdAt || null, updatedAt: item.updatedAt || null
      })) : [];
      return res.json({
        success: true,
        buildSource: {
          id: source.id, name: source.name || null, ownerId: source.ownerId,
          projectId: source.projectId || null, repoHost, runtime: git.runtime || source.image?.imageUrl ? (git.runtime || "image") : null,
          branch: git.branch || null, region: git.region || null, rootDir: git.rootDir || null,
          buildCommandConfigured: Boolean(git.buildCommand), linkedServiceIds: Array.isArray(source.serviceLinks) ? source.serviceLinks.map(item => item.id).filter(Boolean) : [],
          envGroupIds: Array.isArray(source.envGroupIds) ? source.envGroupIds : [],
          envVars, secretFiles, valuesExposed: false, secretFileContentsExposed: false
        }
      });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_BUILD_SOURCE_CONFIGURATION_FAILED", error: String(error.message || "Could not inspect build source configuration.").slice(0, 220) });
    }
  });

  router.get("/build-source/:buildSourceId/builds", async (req, res) => {
    const buildSourceId = String(req.params.buildSourceId || "");
    if (!/^[a-z0-9-]{6,64}$/i.test(buildSourceId)) {
      return res.status(400).json({ success: false, code: "INVALID_BUILD_SOURCE_ID", error: "Invalid Render build source ID." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const sourceResponse = await renderRequest(connection.apiKey, "/build-sources/" + encodeURIComponent(buildSourceId));
      const source = sourceResponse?.buildSource || sourceResponse;
      if (!source || String(source.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "BUILD_SOURCE_NOT_IN_CONNECTED_WORKSPACE", error: "Build source was not found in the connected workspace." });
      }
      const data = await renderRequest(connection.apiKey, "/build-sources/" + encodeURIComponent(buildSourceId) + "/builds?limit=20");
      const builds = unwrapRows(data, "build").map(item => ({
        id: item.id || null, status: item.buildRun?.status || item.status || null,
        createdAt: item.createdAt || null, startedAt: item.buildRun?.buildStartedAt || item.startedAt || null,
        finishedAt: item.buildRun?.buildFinishedAt || item.finishedAt || null,
        commitId: item.buildRun?.commitId || item.commitId || item.commit?.id || null
      }));
      return res.json({ success: true, buildSourceId, builds });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_BUILD_SOURCE_BUILDS_FAILED", error: String(error.message || "Could not load build source history.").slice(0, 220) });
    }
  });

  router.get("/service/:serviceId/events", async (req, res) => {
    const serviceId = String(req.params.serviceId || "");
    if (!/^srv-[a-z0-9]{10,40}$/i.test(serviceId)) {
      return res.status(400).json({ success: false, code: "INVALID_SERVICE_ID", error: "Invalid Render service ID." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const service = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId));
      if (String((service?.service || service)?.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "SERVICE_NOT_IN_CONNECTED_WORKSPACE", error: "Service was not found in the connected workspace." });
      }
      const events = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId) + "/events?limit=50");
      return res.json({ success: true, events: sanitize(unwrapRows(events, "event")) });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_EVENTS_FAILED", error: String(error.message || "Could not load service events.").slice(0, 220) });
    }
  });

  router.put("/service/:serviceId/env-vars/:envVarKey", async (req, res) => {
    const serviceId = String(req.params.serviceId || "");
    const key = String(req.params.envVarKey || "");
    const value = req.body?.value;
    if (!/^srv-[a-z0-9]{10,40}$/i.test(serviceId)) {
      return res.status(400).json({ success: false, code: "INVALID_SERVICE_ID", error: "Invalid Render service ID." });
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key)) {
      return res.status(400).json({ success: false, code: "INVALID_ENV_VAR_KEY", error: "Invalid environment variable key." });
    }
    if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > 16384) {
      return res.status(400).json({ success: false, code: "INVALID_ENV_VAR_VALUE", error: "Provide a text value no larger than 16 KB." });
    }
    const confirmation = String(req.body?.confirmation || "");
    if (confirmation !== "CONFIRM UPDATE ENV " + serviceId + " " + key) {
      return res.status(428).json({ success: false, code: "EXPLICIT_CONFIRMATION_REQUIRED", error: "Type the exact environment update confirmation phrase." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const serviceResponse = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId));
      const service = serviceResponse?.service || serviceResponse;
      if (!service || String(service.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "SERVICE_NOT_IN_CONNECTED_WORKSPACE", error: "Service was not found in the connected workspace." });
      }
      await recordActionAudit({
        ownerUserId: String(req.user.id), workspaceId: connection.workspaceId,
        resourceId: serviceId, action: "env_update:" + key, outcome: "requested"
      });
      const result = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId) + "/env-vars/" + encodeURIComponent(key), {
        method: "PUT", body: { value }
      });
      let auditStatus = "complete";
      try {
        await recordActionAudit({
          ownerUserId: String(req.user.id), workspaceId: connection.workspaceId,
          resourceId: serviceId, action: "env_update:" + key, outcome: "accepted"
        });
      } catch (_) { auditStatus = "pending_reconciliation"; }
      return res.json({ success: true, serviceId, key, valueExposed: false, auditStatus, result: sanitize({ key: result?.key || key }), message: "Render accepted the environment variable update. The value was not stored by IRHCF or returned to the browser. A new deploy is not automatic; trigger one separately if required." });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_ENV_UPDATE_FAILED", error: String(error.message || "Could not update environment variable.").slice(0, 220) });
    }
  });

  router.get("/service/:serviceId/routing", async (req, res) => {
    const serviceId = String(req.params.serviceId || "");
    if (!/^srv-[a-z0-9]{10,40}$/i.test(serviceId)) {
      return res.status(400).json({ success: false, code: "INVALID_SERVICE_ID", error: "Invalid Render service ID." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const service = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId));
      if (String((service?.service || service)?.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "SERVICE_NOT_IN_CONNECTED_WORKSPACE", error: "Service was not found in the connected workspace." });
      }
      const [headersResponse, routesResponse] = await Promise.all([
        renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId) + "/headers?limit=100"),
        renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId) + "/routes?limit=100")
      ]);
      const headers = unwrapRows(headersResponse, "header").map(item => ({
        id: item.id || null,
        name: item.name || null,
        path: item.path || null,
        value: /authorization|\bauth(?:entication|orization|token|header)?\b|cookie|token|secret|key/i.test(String(item.name || "")) ? "[REDACTED]" : item.value || null
      }));
      const routes = unwrapRows(routesResponse, "route").map(item => ({
        id: item.id || null,
        type: item.type || null,
        source: item.source || null,
        destination: item.destination || null,
        priority: item.priority ?? null
      }));
      return res.json({ success: true, serviceId, headers, routes });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_ROUTING_CONFIG_FAILED", error: String(error.message || "Could not load routing configuration.").slice(0, 220) });
    }
  });

  router.get("/service/:serviceId/configuration", async (req, res) => {
    const serviceId = String(req.params.serviceId || "");
    if (!/^srv-[a-z0-9]{10,40}$/i.test(serviceId)) {
      return res.status(400).json({ success: false, code: "INVALID_SERVICE_ID", error: "Invalid Render service ID." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const service = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId));
      if (String((service?.service || service)?.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "SERVICE_NOT_IN_CONNECTED_WORKSPACE", error: "Service was not found in the connected workspace." });
      }
      const [envResponse, secretFileResponse] = await Promise.all([
        renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId) + "/env-vars?limit=100"),
        renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId) + "/secret-files?limit=100")
      ]);
      const envVars = unwrapRows(envResponse, "envVar").map(item => ({
        key: item.key || null,
        valueConfigured: typeof item.value === "string" && item.value.length > 0,
        generateValue: Boolean(item.generateValue)
      }));
      const secretFiles = unwrapRows(secretFileResponse, "secretFile").map(item => ({
        name: item.name || null,
        createdAt: item.createdAt || null,
        updatedAt: item.updatedAt || null
      }));
      const serviceResource = service?.service || service;
      const details = serviceResource.serviceDetails || {};
      let repoHost = null;
      try { repoHost = new URL(serviceResource.repo || "").hostname || null; } catch (_) {}
      const disk = details.disk || serviceResource.disk || {};
      const autoscaling = details.autoscaling || serviceResource.autoscaling || {};
      const serviceMetadata = {
        id: serviceResource.id || serviceId,
        name: serviceResource.name || null,
        type: serviceResource.type || serviceResource.serviceType || null,
        status: serviceResource.suspended || serviceResource.status || null,
        region: details.region || serviceResource.region || null,
        plan: details.plan || serviceResource.plan || null,
        autoDeploy: serviceResource.autoDeploy ?? null,
        autoDeployTrigger: serviceResource.autoDeployTrigger || null,
        numInstances: details.numInstances ?? serviceResource.numInstances ?? null,
        buildSourceId: details.buildSourceId || serviceResource.buildSourceId || null,
        repoHost, branch: serviceResource.branch || null,
        projectId: serviceResource.projectId || null,
        environmentId: serviceResource.environmentId || null,
        disk: disk && (disk.id || disk.sizeGB) ? { id: disk.id || null, name: disk.name || null, sizeGB: disk.sizeGB ?? null } : null,
        autoscaling: autoscaling && Object.keys(autoscaling).length ? {
          enabled: autoscaling.enabled ?? null,
          minInstances: autoscaling.minInstances ?? null,
          maxInstances: autoscaling.maxInstances ?? null,
          targetCPUPercent: autoscaling.targetCPUPercent ?? null,
          targetMemoryPercent: autoscaling.targetMemoryPercent ?? null
        } : null
      };
      return res.json({ success: true, serviceId, serviceMetadata, envVars, secretFiles, valuesExposed: false, secretFileContentsExposed: false });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_CONFIGURATION_FAILED", error: String(error.message || "Could not load service configuration metadata.").slice(0, 220) });
    }
  });

  router.post("/service/:serviceId/domains", async (req, res) => {
    const serviceId = String(req.params.serviceId || "");
    const inputDomain = typeof req.body?.domain === "string" ? req.body.domain.trim().toLowerCase() : "";
    const domain = domainToASCII(inputDomain.replace(/\.$/, ""));
    if (!/^srv-[a-z0-9]{10,40}$/i.test(serviceId)) {
      return res.status(400).json({ success: false, code: "INVALID_SERVICE_ID", error: "Invalid Render service ID." });
    }
    if (!domain || inputDomain !== domain || domain.length > 253 || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain)) {
      return res.status(400).json({ success: false, code: "INVALID_CUSTOM_DOMAIN", error: "Enter a valid fully-qualified domain name." });
    }
    const confirmation = String(req.body?.confirmation || "");
    if (confirmation !== "CONFIRM ADD DOMAIN " + serviceId + " " + domain) {
      return res.status(428).json({ success: false, code: "EXPLICIT_CONFIRMATION_REQUIRED", error: "Type the exact domain confirmation phrase shown in the dashboard." });
    }
    if (process.env.IRHCF_N_RENDERING_POWER_ALLOW_BILLABLE_DOMAIN_CHANGES !== "true") {
      return res.status(403).json({ success: false, code: "BILLABLE_DOMAIN_ACTION_DISABLED", error: "Custom-domain creation is disabled by the zero-budget policy. Enable it only after reviewing the Render workspace allowance and approving any possible charge." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const serviceResponse = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId));
      const service = serviceResponse?.service || serviceResponse;
      if (!service || String(service.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "SERVICE_NOT_IN_CONNECTED_WORKSPACE", error: "Service was not found in the connected workspace." });
      }
      await recordActionAudit({
        ownerUserId: String(req.user.id), workspaceId: connection.workspaceId,
        resourceId: serviceId, action: "domain_add:" + domain, outcome: "requested"
      });
      const result = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId) + "/custom-domains", {
        method: "POST", body: { name: domain }
      });
      let auditStatus = "complete";
      try {
        await recordActionAudit({
          ownerUserId: String(req.user.id), workspaceId: connection.workspaceId,
          resourceId: serviceId, action: "domain_add:" + domain, outcome: "accepted"
        });
      } catch (_) { auditStatus = "pending_reconciliation"; }
      return res.json({ success: true, serviceId, domain, auditStatus, result: sanitize(result), message: "Render accepted the custom domain. Configure DNS at your domain provider and then verify it." });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_DOMAIN_CREATE_FAILED", error: String(error.message || "Could not add custom domain.").slice(0, 220) });
    }
  });

  router.delete("/service/:serviceId/domains/:domainRef", async (req, res) => {
    const serviceId = String(req.params.serviceId || "");
    const domainRef = String(req.params.domainRef || "");
    const isDomainId = /^cdm-[a-z0-9]{10,40}$/i.test(domainRef);
    const normalizedDomain = domainToASCII(domainRef.toLowerCase().replace(/\.$/, ""));
    const isDomainName = normalizedDomain && normalizedDomain.length <= 253 &&
      /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(normalizedDomain);
    if (!/^srv-[a-z0-9]{10,40}$/i.test(serviceId) || (!isDomainId && !isDomainName)) {
      return res.status(400).json({ success: false, code: "INVALID_DOMAIN_REFERENCE", error: "Provide a valid custom-domain ID or fully-qualified domain name." });
    }
    const confirmation = String(req.body?.confirmation || "");
    if (confirmation !== "CONFIRM DELETE DOMAIN " + serviceId + " " + domainRef) {
      return res.status(428).json({ success: false, code: "EXPLICIT_CONFIRMATION_REQUIRED", error: "Type the exact custom-domain deletion confirmation phrase." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const serviceResponse = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId));
      if (String((serviceResponse?.service || serviceResponse)?.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "SERVICE_NOT_IN_CONNECTED_WORKSPACE", error: "Service was not found in the connected workspace." });
      }
      await renderRequest(connection.apiKey,
        "/services/" + encodeURIComponent(serviceId) + "/custom-domains/" + encodeURIComponent(domainRef)
      );
      await recordActionAudit({
        ownerUserId: String(req.user.id), workspaceId: connection.workspaceId,
        resourceId: serviceId, action: "domain_delete:" + domainRef, outcome: "requested"
      });
      await renderRequest(connection.apiKey,
        "/services/" + encodeURIComponent(serviceId) + "/custom-domains/" + encodeURIComponent(domainRef),
        { method: "DELETE" }
      );
      let auditStatus = "complete";
      try {
        await recordActionAudit({
          ownerUserId: String(req.user.id), workspaceId: connection.workspaceId,
          resourceId: serviceId, action: "domain_delete:" + domainRef, outcome: "accepted"
        });
      } catch (_) { auditStatus = "pending_reconciliation"; }
      return res.json({ success: true, serviceId, domainRef, auditStatus, message: "Render accepted custom-domain removal. DNS records at your registrar were not changed." });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_DOMAIN_DELETE_FAILED", error: String(error.message || "Could not remove custom domain.").slice(0, 220) });
    }
  });

  router.post("/service/:serviceId/domains/:domainRef/verify", async (req, res) => {
    const serviceId = String(req.params.serviceId || "");
    const domainRef = String(req.params.domainRef || "");
    const confirmation = String(req.body?.confirmation || "");
    const isDomainId = /^cdm-[a-z0-9]{10,40}$/i.test(domainRef);
    const normalizedDomain = domainToASCII(domainRef.toLowerCase().replace(/\.$/, ""));
    const isDomainName = normalizedDomain && normalizedDomain.length <= 253 &&
      /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(normalizedDomain);
    if (!/^srv-[a-z0-9]{10,40}$/i.test(serviceId) || (!isDomainId && !isDomainName)) {
      return res.status(400).json({ success: false, code: "INVALID_DOMAIN_REFERENCE", error: "Provide a valid custom-domain ID or fully-qualified domain name." });
    }
    if (confirmation !== "CONFIRM VERIFY DOMAIN " + serviceId + " " + domainRef) {
      return res.status(428).json({ success: false, code: "EXPLICIT_CONFIRMATION_REQUIRED", error: "Type the exact DNS verification confirmation phrase." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const serviceResponse = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId));
      if (String((serviceResponse?.service || serviceResponse)?.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "SERVICE_NOT_IN_CONNECTED_WORKSPACE", error: "Service was not found in the connected workspace." });
      }
      await recordActionAudit({
        ownerUserId: String(req.user.id), workspaceId: connection.workspaceId,
        resourceId: serviceId, action: "domain_verify:" + domainRef, outcome: "requested"
      });
      const result = await renderRequest(connection.apiKey,
        "/services/" + encodeURIComponent(serviceId) + "/custom-domains/" + encodeURIComponent(domainRef) + "/verify",
        { method: "POST" }
      );
      let auditStatus = "complete";
      try {
        await recordActionAudit({
          ownerUserId: String(req.user.id), workspaceId: connection.workspaceId,
          resourceId: serviceId, action: "domain_verify:" + domainRef, outcome: "accepted"
        });
      } catch (_) { auditStatus = "pending_reconciliation"; }
      return res.json({ success: true, serviceId, domainRef, auditStatus, result: sanitize(result), message: "Render accepted the DNS verification request." });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_DOMAIN_VERIFY_FAILED", error: String(error.message || "Could not trigger DNS verification.").slice(0, 220) });
    }
  });

  router.get("/service/:serviceId/domains", async (req, res) => {
    const serviceId = String(req.params.serviceId || "");
    if (!/^srv-[a-z0-9]{10,40}$/i.test(serviceId)) {
      return res.status(400).json({ success: false, code: "INVALID_SERVICE_ID", error: "Invalid Render service ID." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const service = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId));
      if (String((service?.service || service)?.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "SERVICE_NOT_IN_CONNECTED_WORKSPACE", error: "Service was not found in the connected workspace." });
      }
      const domains = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId) + "/custom-domains?limit=100");
      return res.json({ success: true, domains: sanitize(unwrapRows(domains, "customDomain")) });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_DOMAINS_FAILED", error: String(error.message || "Could not load custom domains.").slice(0, 220) });
    }
  });

  router.post("/service/:serviceId/headers", async (req, res) => {
    const serviceId = String(req.params.serviceId || "");
    const path = String(req.body?.path || "");
    const name = String(req.body?.name || "");
    const value = String(req.body?.value || "");
    const confirmation = String(req.body?.confirmation || "");
    if (!/^srv-[a-z0-9]{10,40}$/i.test(serviceId)) return res.status(400).json({ success: false, code: "INVALID_SERVICE_ID", error: "Invalid Render service ID." });
    if (!isSafeLocalRulePath(path)) {
      return res.status(400).json({ success: false, code: "INVALID_HEADER_PATH", error: "Header path must be a safe absolute request path without query strings, fragments or parent traversal." });
    }
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/.test(name) || !value || value.length > 4096 || /[\r\n]/.test(value)) {
      return res.status(400).json({ success: false, code: "INVALID_HEADER_RULE", error: "Provide a valid header name and a single-line value up to 4096 characters." });
    }
    if (confirmation !== "CONFIRM ADD HEADER " + serviceId + " " + path + " " + name) {
      return res.status(428).json({ success: false, code: "EXPLICIT_CONFIRMATION_REQUIRED", error: "Type the exact header rule confirmation phrase." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const serviceResponse = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId));
      const service = serviceResponse?.service || serviceResponse;
      if (!service || String(service.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "SERVICE_NOT_IN_CONNECTED_WORKSPACE", error: "Service was not found in the connected workspace." });
      }
      const result = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId) + "/headers", { method: "POST", body: { path, name, value } });
      let auditStatus = "complete";
      try {
        await recordActionAudit({ ownerUserId: String(req.user.id), workspaceId: connection.workspaceId, resourceId: serviceId, action: "header_rule_add:" + name, outcome: "accepted" });
      } catch (_) { auditStatus = "pending_reconciliation"; }
      return res.status(201).json({ success: true, serviceId, auditStatus, header: { id: result?.id || null, path: result?.path || path, name: result?.name || name }, valueExposed: false });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_HEADER_RULE_ADD_FAILED", error: String(error.message || "Could not add header rule.").slice(0, 220) });
    }
  });

  router.post("/service/:serviceId/routes", async (req, res) => {
    const serviceId = String(req.params.serviceId || "");
    const type = String(req.body?.type || "");
    const source = String(req.body?.source || "");
    const destination = String(req.body?.destination || "");
    const priority = req.body?.priority;
    const confirmation = String(req.body?.confirmation || "");
    const validPath = isSafeLocalRulePath;
    if (!/^srv-[a-z0-9]{10,40}$/i.test(serviceId)) return res.status(400).json({ success: false, code: "INVALID_SERVICE_ID", error: "Invalid Render service ID." });
    if (!["redirect", "rewrite"].includes(type) || !validPath(source) || !validPath(destination) ||
        (priority !== undefined && (!Number.isInteger(priority) || priority < 0 || priority > 10000))) {
      return res.status(400).json({ success: false, code: "INVALID_ROUTE_RULE", error: "Use redirect/rewrite with safe absolute source and destination paths; optional priority must be an integer from 0 to 10000." });
    }
    if (confirmation !== "CONFIRM ADD ROUTE " + serviceId + " " + type + " " + source + " " + destination) {
      return res.status(428).json({ success: false, code: "EXPLICIT_CONFIRMATION_REQUIRED", error: "Type the exact redirect/rewrite confirmation phrase." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const serviceResponse = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId));
      const service = serviceResponse?.service || serviceResponse;
      if (!service || String(service.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "SERVICE_NOT_IN_CONNECTED_WORKSPACE", error: "Service was not found in the connected workspace." });
      }
      const body = { type, source, destination, ...(priority === undefined ? {} : { priority }) };
      const result = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId) + "/routes", { method: "POST", body });
      let auditStatus = "complete";
      try {
        await recordActionAudit({ ownerUserId: String(req.user.id), workspaceId: connection.workspaceId, resourceId: serviceId, action: "route_rule_add:" + type, outcome: "accepted" });
      } catch (_) { auditStatus = "pending_reconciliation"; }
      return res.status(201).json({ success: true, serviceId, auditStatus, route: { id: result?.id || null, type: result?.type || type, source: result?.source || source, destination: result?.destination || destination, priority: result?.priority ?? priority ?? null } });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_ROUTE_RULE_ADD_FAILED", error: String(error.message || "Could not add redirect/rewrite rule.").slice(0, 220) });
    }
  });

  router.post("/notifications/workspace", async (req, res) => {
    const connection = await getConnection(String(req.user.id)).catch(() => null);
    if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
    const { emailEnabled, previewNotificationsEnabled, notificationsToSend, confirmation } = req.body || {};
    const body = {};
    if (typeof emailEnabled === "boolean") body.emailEnabled = emailEnabled;
    if (typeof previewNotificationsEnabled === "boolean") body.previewNotificationsEnabled = previewNotificationsEnabled;
    if (["none", "failure", "all"].includes(notificationsToSend)) body.notificationsToSend = notificationsToSend;
    if (!Object.keys(body).length) return res.status(400).json({ success: false, code: "INVALID_NOTIFICATION_SETTINGS", error: "Provide at least one supported notification setting." });
    if (confirmation !== "CONFIRM WORKSPACE NOTIFICATIONS " + connection.workspaceId) {
      return res.status(428).json({ success: false, code: "EXPLICIT_CONFIRMATION_REQUIRED", error: "Type the exact workspace notification confirmation phrase." });
    }
    try {
      const result = await renderRequest(connection.apiKey, "/notification-settings/owners/" + encodeURIComponent(connection.workspaceId), { method: "PATCH", body });
      let auditStatus = "complete";
      try {
        await recordActionAudit({ ownerUserId: String(req.user.id), workspaceId: connection.workspaceId, resourceId: connection.workspaceId, action: "workspace_notification_settings_update", outcome: "accepted" });
      } catch (_) { auditStatus = "pending_reconciliation"; }
      return res.json({ success: true, auditStatus, settings: sanitize(result), message: "Render accepted the notification settings update." });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_NOTIFICATION_SETTINGS_UPDATE_FAILED", error: String(error.message || "Could not update notification settings.").slice(0, 220) });
    }
  });

  router.post("/notifications/service/:serviceId", async (req, res) => {
    const serviceId = String(req.params.serviceId || "");
    if (!/^srv-[a-z0-9]{10,40}$/i.test(serviceId)) return res.status(400).json({ success: false, code: "INVALID_SERVICE_ID", error: "Invalid Render service ID." });
    const { previewNotificationsEnabled, notificationsToSend, confirmation } = req.body || {};
    const body = {};
    if (["default", "true", "false"].includes(previewNotificationsEnabled)) body.previewNotificationsEnabled = previewNotificationsEnabled;
    if (["default", "none", "failure", "all"].includes(notificationsToSend)) body.notificationsToSend = notificationsToSend;
    if (!Object.keys(body).length) return res.status(400).json({ success: false, code: "INVALID_NOTIFICATION_OVERRIDE", error: "Provide at least one supported service notification override." });
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const serviceResponse = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId));
      const service = serviceResponse?.service || serviceResponse;
      if (!service || String(service.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "SERVICE_NOT_IN_CONNECTED_WORKSPACE", error: "Service was not found in the connected workspace." });
      }
      if (confirmation !== "CONFIRM SERVICE NOTIFICATIONS " + serviceId) {
        return res.status(428).json({ success: false, code: "EXPLICIT_CONFIRMATION_REQUIRED", error: "Type the exact service notification confirmation phrase." });
      }
      const result = await renderRequest(connection.apiKey, "/notification-settings/overrides/services/" + encodeURIComponent(serviceId), { method: "PATCH", body });
      let auditStatus = "complete";
      try {
        await recordActionAudit({ ownerUserId: String(req.user.id), workspaceId: connection.workspaceId, resourceId: serviceId, action: "service_notification_override_update", outcome: "accepted" });
      } catch (_) { auditStatus = "pending_reconciliation"; }
      return res.json({ success: true, serviceId, auditStatus, settings: sanitize(result), message: "Render accepted the service notification override update." });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_NOTIFICATION_OVERRIDE_UPDATE_FAILED", error: String(error.message || "Could not update service notification overrides.").slice(0, 220) });
    }
  });

  router.get("/sandbox-group/:sandboxGroupId/resources", async (req, res) => {
    const sandboxGroupId = String(req.params.sandboxGroupId || "");
    if (!/^sbg-[0-9a-v]{20}$/i.test(sandboxGroupId)) {
      return res.status(400).json({ success: false, code: "INVALID_SANDBOX_GROUP_ID", error: "Invalid Render sandbox group ID." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const groupResponse = await renderRequest(connection.apiKey, "/sandbox-groups/" + encodeURIComponent(sandboxGroupId));
      const group = groupResponse?.sandboxGroup || groupResponse;
      if (!group || String(group.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "SANDBOX_GROUP_NOT_IN_CONNECTED_WORKSPACE", error: "Sandbox group was not found in the connected workspace." });
      }
      const ownerId = encodeURIComponent(connection.workspaceId);
      const requests = [
        ["builds", "/sandbox-groups/" + encodeURIComponent(sandboxGroupId) + "/builds?limit=20"],
        ["snapshots", "/sandbox-groups/" + encodeURIComponent(sandboxGroupId) + "/snapshots?ownerId=" + ownerId + "&limit=20"],
        ["credentials", "/sandbox-groups/" + encodeURIComponent(sandboxGroupId) + "/credentials"]
      ];
      const entries = await Promise.all(requests.map(async ([key, path]) => {
        try {
          const data = await renderRequest(connection.apiKey, path);
          if (key === "builds") return [key, unwrapRows(data, "sandboxBuild").map(item => ({
            id: item.id || null, name: item.name || null, status: item.status || null,
            createdAt: item.createdAt || null, updatedAt: item.updatedAt || null
          }))];
          if (key === "snapshots") return [key, unwrapRows(data, "sandboxSnapshot").map(item => ({
            id: item.id || null, name: item.name || null, status: item.status || null,
            createdAt: item.createdAt || null, expiresAt: item.expiresAt || null
          }))];
          return [key, unwrapRows(data, "credential").map(item => ({
            id: item.id || null, name: item.name || null,
            createdAt: item.createdAt || null, updatedAt: item.updatedAt || null
          }))];
        } catch (error) {
          return [key, { unavailable: true, code: error.code || "RESOURCE_UNAVAILABLE" }];
        }
      }));
      return res.json({ success: true, sandboxGroupId, resources: Object.fromEntries(entries), credentialValuesExposed: false, sandboxExecutionTriggered: false });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_SANDBOX_GROUP_RESOURCES_FAILED", error: String(error.message || "Could not load sandbox group resources.").slice(0, 220) });
    }
  });

  router.get("/webhook/:webhookId/events", async (req, res) => {
    const webhookId = String(req.params.webhookId || "");
    if (!/^whk-[a-z0-9]{20}$/i.test(webhookId)) {
      return res.status(400).json({ success: false, code: "INVALID_WEBHOOK_ID", error: "Invalid Render webhook ID." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const webhooks = await renderList(connection.apiKey, "/webhooks", connection.workspaceId, "webhook");
      if (!webhooks.items.some(item => String(item.id || "") === webhookId)) {
        return res.status(404).json({ success: false, code: "WEBHOOK_NOT_IN_CONNECTED_WORKSPACE", error: "Webhook was not found in the connected workspace." });
      }
      const data = await renderRequest(connection.apiKey, "/webhooks/" + encodeURIComponent(webhookId) + "/events?limit=50");
      const events = unwrapRows(data, "webhookEvent").map(item => ({
        id: item.id || null, eventId: item.eventId || null,
        eventType: item.eventType || null, sentAt: item.sentAt || null,
        statusCode: item.statusCode ?? null
      }));
      return res.json({ success: true, webhookId, events, responseBodiesExposed: false, errorDetailsExposed: false });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_WEBHOOK_EVENTS_FAILED", error: String(error.message || "Could not load webhook delivery history.").slice(0, 220) });
    }
  });

  router.get("/render-audit", async (req, res) => {
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const data = await renderRequest(connection.apiKey, "/owners/" + encodeURIComponent(connection.workspaceId) + "/audit-logs?limit=100&direction=backward");
      const logs = unwrapRows(data, "auditLog").map(item => ({
        id: item.id || null,
        timestamp: item.timestamp || null,
        event: item.event || null,
        status: item.status || null,
        actor: item.actor ? { type: item.actor.type || null, id: item.actor.id || null } : null,
        metadata: item.metadata && typeof item.metadata === "object"
          ? Object.fromEntries(Object.entries(item.metadata)
            .filter(([key]) => ["service", "serviceId", "project", "projectId", "environment", "environmentId", "field", "resource", "resourceId"].includes(key))
            .map(([key, value]) => [key, sanitize(value)]))
          : {}
      }));
      return res.json({ success: true, fetchedAt: new Date().toISOString(), logs });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_AUDIT_LOGS_FAILED", error: String(error.message || "Could not load Render workspace audit logs.").slice(0, 220) });
    }
  });

  router.get("/audit", async (req, res) => {
    try {
      const result = await pool.query(
        "SELECT id, workspace_id, resource_type, resource_id, action, outcome, created_at FROM irhcf_n_rendering_power_action_audit WHERE owner_user_id = $1 ORDER BY created_at DESC LIMIT 100",
        [String(req.user.id)]
      );
      return res.json({ success: true, audit: Array.isArray(result?.rows) ? result.rows : [] });
    } catch (_) {
      return res.status(503).json({ success: false, code: "N_RENDERING_POWER_AUDIT_UNAVAILABLE", error: "Could not load the cloud action audit trail." });
    }
  });

  async function recordActionAudit({ ownerUserId, workspaceId, resourceId, resourceType = "service", action, outcome }) {
    await pool.query(
      `INSERT INTO irhcf_n_rendering_power_action_audit
        (id, owner_user_id, workspace_id, resource_type, resource_id, action, outcome)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [randomUUID(), ownerUserId, workspaceId, resourceType, resourceId, action, outcome]
    );
  }
  router.post("/service/:serviceId/actions", async (req, res) => {
    const serviceId = String(req.params.serviceId || "");
    const action = String(req.body?.action || "");
    const confirmation = String(req.body?.confirmation || "");
    const allowed = new Set(["deploy", "restart", "suspend", "resume", "rollback"]);
    if (!/^srv-[a-z0-9]{10,40}$/i.test(serviceId)) {
      return res.status(400).json({ success: false, code: "INVALID_SERVICE_ID", error: "Invalid Render service ID." });
    }
    if (!allowed.has(action)) {
      return res.status(400).json({ success: false, code: "ACTION_NOT_ALLOWED", error: "This service action is not enabled." });
    }
    const deployId = String(req.body?.deployId || "");
    if (action === "rollback" && !/^dep-[a-z0-9]{10,40}$/i.test(deployId)) {
      return res.status(400).json({ success: false, code: "INVALID_DEPLOY_ID", error: "Select a valid previous deploy to roll back to." });
    }
    const expectedConfirmation = "CONFIRM " + action.toUpperCase() + " " + serviceId + (action === "rollback" ? " " + deployId : "");
    if (confirmation !== expectedConfirmation) {
      return res.status(428).json({ success: false, code: "EXPLICIT_CONFIRMATION_REQUIRED", error: "Type the exact confirmation phrase shown in the dashboard." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const serviceResponse = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId));
      const service = serviceResponse?.service || serviceResponse;
      if (!service || String(service.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "SERVICE_NOT_IN_CONNECTED_WORKSPACE", error: "Service was not found in the connected workspace." });
      }
      const servicePlan = String(service.plan || service.serviceDetails?.plan || "").toLowerCase();
      if (["deploy", "resume", "rollback"].includes(action) && servicePlan !== "free" &&
          process.env.IRHCF_N_RENDERING_POWER_ALLOW_PAID_OPERATIONS !== "true") {
        return res.status(403).json({ success: false, code: "PAID_OPERATION_DISABLED", error: "Deploy, resume and rollback are blocked for paid or unverified plans under the zero-budget policy. Enable only after explicit budget approval." });
      }
      if (action === "rollback") {
        const deploy = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId) + "/deploys/" + encodeURIComponent(deployId));
        const deployResource = deploy?.deploy || deploy;
        if (!deployResource?.serviceId || String(deployResource.serviceId) !== serviceId) {
          return res.status(400).json({ success: false, code: "DEPLOY_SERVICE_MISMATCH", error: "Selected deploy does not belong to this service." });
        }
        if (!deployResource || deployResource.status !== "deactivated") {
          return res.status(409).json({ success: false, code: "DEPLOY_NOT_ROLLBACK_ELIGIBLE", error: "Only a deactivated deploy can be considered for rollback; Render performs the final eligibility check." });
        }
      }
      await recordActionAudit({
        ownerUserId: String(req.user.id), workspaceId: connection.workspaceId,
        resourceId: serviceId, action, outcome: "requested"
      });
      const method = "POST";
      const suffix = action === "deploy" ? "/deploys" : action === "rollback" ? "/rollback" : "/" + action;
      const body = action === "deploy"
        ? { clearCache: "do_not_clear" }
        : action === "rollback" ? { deployId } : undefined;
      const result = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId) + suffix, { method, body });
      let auditStatus = "complete";
      try {
        await recordActionAudit({
          ownerUserId: String(req.user.id), workspaceId: connection.workspaceId,
          resourceId: serviceId, action, outcome: "accepted"
        });
      } catch (_) { auditStatus = "pending_reconciliation"; }
      return res.json({ success: true, action, serviceId, serviceName: service.name || serviceId, auditStatus, result: sanitize(result), message: "Render accepted the request. Check deploys and events for its final status." });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_ACTION_FAILED", error: String(error.message || "Render action failed.").slice(0, 220) });
    }
  });

  router.get("/service/:serviceId/deploys", async (req, res) => {
    const serviceId = String(req.params.serviceId || "");
    if (!/^srv-[a-z0-9]{10,40}$/i.test(serviceId)) {
      return res.status(400).json({ success: false, code: "INVALID_SERVICE_ID", error: "Invalid Render service ID." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const service = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId));
      if (String((service?.service || service)?.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "SERVICE_NOT_IN_CONNECTED_WORKSPACE", error: "Service was not found in the connected workspace." });
      }
      const data = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId) + "/deploys?limit=20");
      return res.json({ success: true, deploys: sanitize(unwrapRows(data, "deploy")) });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_DEPLOYS_FAILED", error: String(error.message || "Could not load deploy history.").slice(0, 220) });
    }
  });

  router.get("/observability/streams", async (req, res) => {
    const resourceId = String(req.query.resourceId || "");
    if (resourceId && !/^srv-[a-z0-9]{10,40}$/i.test(resourceId)) {
      return res.status(400).json({ success: false, code: "INVALID_SERVICE_ID", error: "Provide a valid service ID for its log stream override." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const ownerId = encodeURIComponent(connection.workspaceId);
      const requests = [
        ["metrics", "/metrics-stream/" + ownerId],
        ["workspaceLogs", "/logs/streams/owner/" + ownerId]
      ];
      if (resourceId) {
        const serviceResponse = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(resourceId));
        const service = serviceResponse?.service || serviceResponse;
        if (!service || String(service.ownerId || "") !== String(connection.workspaceId)) {
          return res.status(404).json({ success: false, code: "SERVICE_NOT_IN_CONNECTED_WORKSPACE", error: "Service was not found in the connected workspace." });
        }
        requests.push(["serviceLogs", "/logs/streams/resource/" + encodeURIComponent(resourceId)]);
      }
      const entries = await Promise.all(requests.map(async ([key, path]) => {
        try { return [key, sanitize(await renderRequest(connection.apiKey, path))]; }
        catch (error) { return [key, { available: false, code: error.code || "STREAM_CONFIG_UNAVAILABLE" }]; }
      }));
      return res.json({ success: true, resourceId: resourceId || null, streams: Object.fromEntries(entries), tokensExposed: false });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_STREAM_CONFIG_FAILED", error: String(error.message || "Could not load observability stream settings.").slice(0, 220) });
    }
  });

  router.get("/observability", async (req, res) => {
    const resourceId = String(req.query.resourceId || "");
    if (!/^(srv|dpg|red)-[a-z0-9]{10,40}$/i.test(resourceId)) {
      return res.status(400).json({ success: false, code: "INVALID_RESOURCE_ID", error: "Choose a valid service or datastore resource ID." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const resourcePath = resourceId.startsWith("srv-") ? "/services/" + encodeURIComponent(resourceId) :
        resourceId.startsWith("dpg-") ? "/postgres/" + encodeURIComponent(resourceId) :
        "/key-value/" + encodeURIComponent(resourceId);
      const resourceResponse = await renderRequest(connection.apiKey, resourcePath);
      const resource = resourceResponse?.service || resourceResponse?.postgres || resourceResponse?.keyValue || resourceResponse;
      if (!resource || String(resource.ownerId || "") !== String(connection.workspaceId)) {
        return res.status(404).json({ success: false, code: "RESOURCE_NOT_IN_CONNECTED_WORKSPACE", error: "Resource was not found in the connected workspace." });
      }
      const end = new Date();
      const start = new Date(end.getTime() - 60 * 60 * 1000);
      const query = "?resource=" + encodeURIComponent(resourceId) +
        "&startTime=" + encodeURIComponent(start.toISOString()) +
        "&endTime=" + encodeURIComponent(end.toISOString()) +
        "&resolutionSeconds=60";
      const metricPaths = {
        cpu: "/metrics/cpu" + query,
        memory: "/metrics/memory" + query,
        latency: "/metrics/http-latency" + query
      };
      const [cpu, memory, latency, logs] = await Promise.all([
        renderRequest(connection.apiKey, metricPaths.cpu).then(sanitize).catch(error => ({ unavailable: true, message: redactLogText(error.message) })),
        renderRequest(connection.apiKey, metricPaths.memory).then(sanitize).catch(error => ({ unavailable: true, message: redactLogText(error.message) })),
        resourceId.startsWith("srv-")
          ? renderRequest(connection.apiKey, metricPaths.latency).then(sanitize).catch(error => ({ unavailable: true, message: redactLogText(error.message) }))
          : Promise.resolve({ unavailable: true, message: "HTTP latency applies to web services." }),
        renderRequest(connection.apiKey, "/logs?ownerId=" + encodeURIComponent(connection.workspaceId) +
          "&resource=" + encodeURIComponent(resourceId) +
          "&startTime=" + encodeURIComponent(start.toISOString()) +
          "&endTime=" + encodeURIComponent(end.toISOString()) + "&limit=50")
          .then(value => sanitizeLogs(value)).catch(error => ({ unavailable: true, message: redactLogText(error.message) }))
      ]);
      return res.json({ success: true, resourceId, window: { start: start.toISOString(), end: end.toISOString() }, metrics: { cpu, memory, latency }, logs });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_OBSERVABILITY_FAILED", error: String(error.message || "Could not load metrics and logs.").slice(0, 220) });
    }
  });

  return router;
}

module.exports = { createNRenderingPowerRouter, sanitize };
