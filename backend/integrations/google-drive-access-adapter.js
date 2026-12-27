"use strict";

const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";
const MIME_ALLOWLIST = new Set([
  "application/vnd.google-apps.document",
  "application/vnd.google-apps.spreadsheet",
  "application/vnd.google-apps.presentation",
  "text/plain"
]);

function scopesFromCredentials(credentials) {
  const raw = String(credentials?.scope || "");
  const scopes = new Set(raw.split(/\s+/).filter(Boolean));
  const result = new Set();
  if (scopes.has("https://www.googleapis.com/auth/drive") ||
      scopes.has("https://www.googleapis.com/auth/drive.file")) {
    for (const action of ["read", "analyze", "create", "update", "delete"]) result.add(action);
  }
  if (scopes.has("https://www.googleapis.com/auth/drive.readonly")) {
    result.add("read");
    result.add("analyze");
  }
  if (scopes.has("https://www.googleapis.com/auth/drive.metadata.readonly")) result.add("read");
  return [...result];
}

function safeResource(resourceType, resourceId) {
  const type = String(resourceType || "").trim().toLowerCase();
  const id = String(resourceId || "").trim();
  return ["drive_file", "drive_folder"].includes(type) &&
    ((type === "drive_folder" && id === "root") || /^[A-Za-z0-9_-]{8,180}$/.test(id));
}

function createGoogleDriveAccessAdapter({
  pool,
  fetchImpl = globalThis.fetch,
  getCredentials
} = {}) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("A PostgreSQL pool is required.");
  if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required.");
  const loadCredentials = getCredentials || (async account => {
    return require("./connected-account-service").getGoogleCredentials(pool, account);
  });

  async function request(path, accessToken, options = {}) {
    const response = await fetchImpl(DRIVE_API + path, {
      ...options,
      headers: {
        Authorization: "Bearer " + accessToken,
        Accept: "application/json",
        ...(options.headers || {})
      },
      signal: options.signal || AbortSignal.timeout(15000)
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error("Google Drive request was rejected.");
      error.code = "GOOGLE_DRIVE_REQUEST_FAILED";
      error.status = response.status;
      throw error;
    }
    return body;
  }

  async function inspectResource(account, resourceType, resourceId) {
    if (!safeResource(resourceType, resourceId)) return { verified: false, providerScopes: [] };
    const credentials = await loadCredentials(account);
    const accessToken = String(credentials?.access_token || "");
    const providerScopes = scopesFromCredentials(credentials);
    if (!accessToken || !providerScopes.length) return { verified: false, providerScopes: [] };
    try {
      const metadata = await request(
        "/files/" + encodeURIComponent(resourceId) +
          "?supportsAllDrives=true&fields=id,name,mimeType,trashed,capabilities(canDownload,canEdit,canDelete,canAddChildren)",
        accessToken
      );
      if ((!metadata.id || (resourceId !== "root" && metadata.id !== resourceId)) || metadata.trashed === true) {
        return { verified: false, providerScopes: [] };
      }
      if (resourceType === "drive_folder" && metadata.mimeType !== DRIVE_FOLDER_MIME) {
        return { verified: false, providerScopes: [] };
      }
      if (resourceType === "drive_file" && metadata.mimeType === DRIVE_FOLDER_MIME) {
        return { verified: false, providerScopes: [] };
      }
      const capabilities = metadata.capabilities || {};
      const effective = providerScopes.filter(scope => {
        if (scope === "read" || scope === "analyze") return capabilities.canDownload === true || scope === "read";
        if (scope === "create") return resourceType === "drive_folder" && capabilities.canAddChildren === true;
        if (scope === "update") return resourceType === "drive_file" && capabilities.canEdit === true;
        if (scope === "delete") return resourceType === "drive_file" && capabilities.canDelete === true;
        return false;
      });
      return {
        verified: true,
        providerScopes: effective,
        resource: {
          id: metadata.id,
          name: String(metadata.name || "").slice(0, 255),
          mimeType: metadata.mimeType,
          resourceType
        }
      };
    } catch (error) {
      if ([403, 404].includes(error?.status)) return { verified: false, providerScopes: [] };
      throw error;
    }
  }

  async function verifyResourceAccess({ account, resourceType, resourceId } = {}) {
    return inspectResource(account, resourceType, resourceId);
  }

  async function executeAction({ account, grant, action, payload = {} } = {}) {
    if (!grant || !["read", "analyze", "create", "update", "delete"].includes(action)) {
      throw Object.assign(new Error("Unsupported Google Drive action."), { code: "GOOGLE_DRIVE_ACTION_UNSUPPORTED" });
    }
    const verification = await inspectResource(account, grant.resourceType, grant.resourceId);
    if (verification.verified !== true || !verification.providerScopes.includes(action) ||
        !grant.scopes.includes(action)) {
      throw Object.assign(new Error("The selected Google Drive resource is not authorized for this action."), { code: "GOOGLE_DRIVE_RESOURCE_NOT_AUTHORIZED" });
    }
    const credentials = await loadCredentials(account);
    const accessToken = String(credentials?.access_token || "");
    if (!accessToken) throw new Error("Google Drive authorization is unavailable.");
    const resourceId = encodeURIComponent(grant.resourceId);

    if (action === "read" || action === "analyze") {
      return request(
        "/files/" + resourceId + "?supportsAllDrives=true&fields=id,name,mimeType,webViewLink,modifiedTime,size,owners(displayName,emailAddress)",
        accessToken
      );
    }

    if (action === "create") {
      if (grant.resourceType !== "drive_folder") {
        throw Object.assign(new Error("Create is allowed only inside a specifically granted Drive folder."), { code: "GOOGLE_DRIVE_CREATE_TARGET_INVALID" });
      }
      const name = String(payload.name || "").trim();
      const mimeType = String(payload.mimeType || "text/plain").trim();
      if (!name || name.length > 255 || /[\\/\u0000-\u001f]/.test(name) || !MIME_ALLOWLIST.has(mimeType)) {
        throw Object.assign(new Error("Provide a safe file name and an allowed file type."), { code: "GOOGLE_DRIVE_CREATE_PAYLOAD_INVALID" });
      }
      return request("/files?fields=id,name,mimeType,parents,webViewLink", accessToken, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, mimeType, parents: [grant.resourceId] })
      });
    }

    if (action === "update") {
      if (grant.resourceType !== "drive_file") {
        throw Object.assign(new Error("Update requires one specifically granted Drive file."), { code: "GOOGLE_DRIVE_UPDATE_TARGET_INVALID" });
      }
      const metadata = {};
      if (typeof payload.name === "string") {
        const name = payload.name.trim();
        if (!name || name.length > 255 || /[\\/\u0000-\u001f]/.test(name)) {
          throw Object.assign(new Error("The file name is invalid."), { code: "GOOGLE_DRIVE_UPDATE_PAYLOAD_INVALID" });
        }
        metadata.name = name;
      }
      if (typeof payload.description === "string") metadata.description = payload.description.slice(0, 1000);
      if (!Object.keys(metadata).length || Object.keys(payload).some(key => !["name", "description"].includes(key))) {
        throw Object.assign(new Error("Only the file name and description can be changed by this adapter."), { code: "GOOGLE_DRIVE_UPDATE_PAYLOAD_INVALID" });
      }
      return request("/files/" + resourceId + "?fields=id,name,mimeType,modifiedTime", accessToken, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(metadata)
      });
    }

    if (action === "delete") {
      if (grant.resourceType !== "drive_file") {
        throw Object.assign(new Error("Delete requires one specifically granted Drive file."), { code: "GOOGLE_DRIVE_DELETE_TARGET_INVALID" });
      }
      await request("/files/" + resourceId, accessToken, { method: "DELETE" });
      return { id: grant.resourceId, deleted: true };
    }

    throw Object.assign(new Error("Unsupported Google Drive action."), { code: "GOOGLE_DRIVE_ACTION_UNSUPPORTED" });
  }

  return Object.freeze({ verifyResourceAccess, executeAction });
}

module.exports = {
  DRIVE_API,
  DRIVE_FOLDER_MIME,
  scopesFromCredentials,
  safeResource,
  createGoogleDriveAccessAdapter
};
