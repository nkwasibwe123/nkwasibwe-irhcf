"use strict";

const express = require("express");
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
  maintenance: "/maintenance",
  blueprints: "/blueprints",
  buildSources: "/build-sources",
  webhooks: "/webhooks",
  registryCredentials: "/registrycredentials",
  notificationOverrides: "/notification-settings/overrides",
  sandboxes: "/sandboxes",
  sandboxGroups: "/sandbox-groups"
});
const SECRET_KEY_PATTERN = /api.?key|access.?key|credential|password|secret|token|authorization|connection.?string|private.?key|ssh.?key|envvars|secretfiles/i;

function sanitize(value) {
  if (Array.isArray(value)) return value.map(sanitize);
  if (!value || typeof value !== "object") return value;
  const result = {};
  for (const [key, child] of Object.entries(value)) {
    if (SECRET_KEY_PATTERN.test(key)) continue;
    result[key] = sanitize(child);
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

  async function renderList(apiKey, path, workspaceId, itemKey) {
    const items = [];
    let cursor = "";
    let pages = 0;
    do {
      const params = new URLSearchParams({ ownerId: workspaceId, limit: "100" });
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
        headers: {
          Accept: "application/json",
          Authorization: "Bearer " + apiKey,
          ...(body === undefined ? {} : { "Content-Type": "application/json" })
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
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
    if (!configuredOwnerId || !configuredOwnerDbUserId || String(req.user?.id || "") !== configuredOwnerDbUserId) {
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
        credentialEncryptionReady: Boolean(process.env.IRHCF_CREDENTIALS_KEY)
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
      const owners = unwrapRows(await renderRequest(apiKey, "/owners?limit=100"), "owner")
        .filter(item => item && typeof item.id === "string" && item.id);
      if (!owners.length) {
        return res.status(403).json({ success: false, code: "RENDER_WORKSPACE_NOT_AVAILABLE", error: "The API key did not expose a Render workspace." });
      }
      return res.json({
        success: true,
        workspaces: owners.map(item => ({ id: item.id, name: String(item.name || "Render workspace") }))
      });
    } catch (error) {
      const status = error.status || 502;
      return res.status(status).json({
        success: false,
        code: error.code || "RENDER_WORKSPACE_LOOKUP_FAILED",
        error: String(error.message || "Could not verify Render workspaces.").slice(0, 220)
      });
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
      if (!requestedWorkspaceId && owners.length > 1) {
        return res.status(409).json({
          success: false,
          code: "RENDER_WORKSPACE_SELECTION_REQUIRED",
          error: "Choose the Render workspace to connect.",
          workspaces: owners.map(item => ({ id: item.id, name: String(item.name || "Render workspace") }))
        });
      }
      const workspace = requestedWorkspaceId
        ? owners.find(item => String(item?.id || "") === requestedWorkspaceId)
        : owners[0];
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
            key === "disks" ? "disk" : key === "maintenance" ? "maintenance" :
            key === "projects" ? "project" : key === "blueprints" ? "blueprint" :
            key === "buildSources" ? "buildSource" : key === "webhooks" ? "webhook" :
            key === "registryCredentials" ? "registryCredential" :
            key === "notificationOverrides" ? "notificationOverride" :
            key === "sandboxes" ? "sandbox" : key === "sandboxGroups" ? "sandboxGroup" : "service";
          return [key, await renderList(connection.apiKey, path, connection.workspaceId, itemKey)];
        } catch (error) {
          return [key, { available: false, items: [], truncated: false, code: error.code || "RESOURCE_UNAVAILABLE", message: String(error.message || "Unavailable").slice(0, 180) }];
        }
      }));
      const result = Object.fromEntries(resources);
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

  router.get("/service/:serviceId/deploys", async (req, res) => {
    const serviceId = String(req.params.serviceId || "");
    if (!/^srv-[a-z0-9]{10,40}$/i.test(serviceId)) {
      return res.status(400).json({ success: false, code: "INVALID_SERVICE_ID", error: "Invalid Render service ID." });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });
      const data = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId) + "/deploys?limit=20");
      return res.json({ success: true, deploys: sanitize(unwrapRows(data, "deploy")) });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_DEPLOYS_FAILED", error: String(error.message || "Could not load deploy history.").slice(0, 220) });
    }
  });


  // Owner-confirmed actions are limited to existing free services. Resource creation,
  // deletion, scaling, environment changes and paid-plan operations remain unavailable.
  router.post("/service/:serviceId/actions", async (req, res) => {
    const serviceId = String(req.params.serviceId || "");
    if (!/^srv-[a-z0-9]{10,40}$/i.test(serviceId)) {
      return res.status(400).json({ success: false, code: "INVALID_SERVICE_ID", error: "Invalid Render service ID." });
    }
    const action = String(req.body?.action || "");
    if (!["deploy", "restart"].includes(action) ||
        Object.keys(req.body || {}).some(key => !["action", "confirmation"].includes(key))) {
      return res.status(400).json({ success: false, code: "RENDER_ACTION_NOT_ALLOWED", error: "Only deploy and restart actions are available." });
    }
    const expectedConfirmation = action.toUpperCase() + " " + serviceId;
    if (req.body?.confirmation !== expectedConfirmation) {
      return res.status(400).json({
        success: false,
        code: "RENDER_ACTION_CONFIRMATION_REQUIRED",
        error: "Type the exact confirmation phrase before this service action.",
        requiredPhrase: expectedConfirmation
      });
    }
    try {
      const connection = await getConnection(String(req.user.id));
      if (!connection) return res.status(409).json({ success: false, code: "RENDER_NOT_CONNECTED", error: "Connect a Render workspace first." });

      const serviceResponse = await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId));
      const service = serviceResponse?.service || serviceResponse;
      const serviceOwnerId = String(service?.ownerId || service?.owner?.id || "");
      if (!service || String(service.id || "") !== serviceId || !serviceOwnerId || serviceOwnerId !== connection.workspaceId) {
        return res.status(404).json({ success: false, code: "RENDER_SERVICE_NOT_IN_SELECTED_WORKSPACE", error: "The service could not be verified in the selected workspace." });
      }
      const plan = String(service.plan || service.serviceDetails?.plan || "").toLowerCase();
      if (plan !== "free") {
        return res.status(409).json({ success: false, code: "RENDER_FREE_PLAN_REQUIRED", error: "This action is blocked unless Render confirms the service is on the free plan." });
      }
      if (service.type === "cron_job") {
        return res.status(409).json({ success: false, code: "RENDER_ACTION_UNSUPPORTED_FOR_CRON", error: "Render does not support this action for cron jobs." });
      }
      if (service.suspended === "suspended") {
        return res.status(409).json({ success: false, code: "RENDER_SERVICE_SUSPENDED", error: "Resume the service in Render before deploying or restarting it." });
      }

      const result = action === "deploy"
        ? await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId) + "/deploys", {
            method: "POST",
            body: { clearCache: "do_not_clear" }
          })
        : await renderRequest(connection.apiKey, "/services/" + encodeURIComponent(serviceId) + "/restart", { method: "POST" });

      return res.status(action === "deploy" ? 201 : 200).json({
        success: true,
        action,
        service: { id: serviceId, name: String(service.name || serviceId) },
        result: sanitize(result),
        ownerConfirmationRequired: true,
        costPolicy: "free_plan_only"
      });
    } catch (error) {
      return res.status(error.status || 502).json({
        success: false,
        code: error.code || "RENDER_SERVICE_ACTION_FAILED",
        error: String(error.message || "Render service action failed.").slice(0, 220)
      });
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
        renderRequest(connection.apiKey, metricPaths.cpu).then(sanitize).catch(error => ({ unavailable: true, message: error.message })),
        renderRequest(connection.apiKey, metricPaths.memory).then(sanitize).catch(error => ({ unavailable: true, message: error.message })),
        resourceId.startsWith("srv-")
          ? renderRequest(connection.apiKey, metricPaths.latency).then(sanitize).catch(error => ({ unavailable: true, message: error.message }))
          : Promise.resolve({ unavailable: true, message: "HTTP latency applies to web services." }),
        renderRequest(connection.apiKey, "/logs?ownerId=" + encodeURIComponent(connection.workspaceId) +
          "&resource=" + encodeURIComponent(resourceId) +
          "&startTime=" + encodeURIComponent(start.toISOString()) +
          "&endTime=" + encodeURIComponent(end.toISOString()) + "&limit=50")
          .then(value => sanitize(value)).catch(error => ({ unavailable: true, message: error.message }))
      ]);
      return res.json({ success: true, resourceId, window: { start: start.toISOString(), end: end.toISOString() }, metrics: { cpu, memory, latency }, logs });
    } catch (error) {
      return res.status(error.status || 502).json({ success: false, code: error.code || "RENDER_OBSERVABILITY_FAILED", error: String(error.message || "Could not load metrics and logs.").slice(0, 220) });
    }
  });

  return router;
}

module.exports = { createNRenderingPowerRouter, sanitize };
