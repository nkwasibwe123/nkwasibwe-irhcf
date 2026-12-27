"use strict";

const { GITHUB_API } = require("./github-oauth");
const { ACTION_SCOPE } = require("../core/external-access-consent");
const { decryptJson: defaultDecryptJson } = require("../core/secure-credentials");

const MAX_FILE_BYTES = 64 * 1024;
const MAX_README_CHARS = 12000;

function parseRepositoryId(value) {
  const raw = String(value || "").trim();
  const match = raw.match(/^([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})$/);
  if (!match || match[1] === "." || match[2] === "." || match[1] === ".." || match[2] === "..") {
    throw Object.assign(new Error("Use one exact GitHub repository in owner/repository format."), { code: "GITHUB_RESOURCE_ID_INVALID" });
  }
  return { owner: match[1], repo: match[2], fullName: match[1] + "/" + match[2] };
}

function parseFilePath(value) {
  const path = String(value || "").trim();
  const parts = path.split("/");
  if (!path || path.length > 240 || path.startsWith("/") || path.includes("\\") ||
      /[\u0000-\u001f\u007f]/.test(path) ||
      parts.some(part => !part || part === "." || part === "..") ||
      /^\.github\/workflows(?:\/|$)/i.test(path) ||
      /^\.git(?:\/|$)/i.test(path)) {
    throw Object.assign(new Error("The file path is invalid or is a protected automation path."), { code: "GITHUB_FILE_PATH_INVALID" });
  }
  return path;
}

function parseBranch(value, fallback) {
  const branch = String(value || fallback || "").trim();
  if (!branch || branch.length > 100 || branch.startsWith("/") || branch.includes("..") ||
      branch.includes("\\") || /[^A-Za-z0-9._/-]/.test(branch)) {
    throw Object.assign(new Error("The repository branch is invalid."), { code: "GITHUB_BRANCH_INVALID" });
  }
  return branch;
}

function grantedProviderScopes(credentials, permissions) {
  const raw = Array.isArray(credentials?.scopes)
    ? credentials.scopes
    : String(credentials?.scope || "").split(/[ ,]+/);
  const scopes = new Set(raw.map(value => String(value).trim()).filter(Boolean));
  const hasRepoScope = scopes.has("public_repo") || scopes.has("repo");
  if (!hasRepoScope || permissions?.pull !== true && permissions?.push !== true && permissions?.admin !== true) {
    return [];
  }
  const result = ["read", "analyze"];
  if (permissions.push === true || permissions.admin === true) result.push("create", "update");
  if (permissions.admin === true) result.push("delete");
  return result;
}

function createGitHubAccessAdapter({ pool, decryptJson = defaultDecryptJson, fetchImpl = globalThis.fetch } = {}) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("PostgreSQL pool is required.");
  if (typeof decryptJson !== "function") throw new TypeError("Credential decryption is required.");
  if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required.");

  async function getAccount(accountId, userId) {
    const result = await pool.query(
      `SELECT id, user_id, platform, status, scopes, external_account_id,
              display_name, encrypted_credentials
         FROM connected_accounts
        WHERE id = $1 AND user_id = $2 AND platform = 'github' AND status = 'active'
        LIMIT 1`,
      [Number(accountId), Number(userId)]
    );
    return result.rows[0] || null;
  }

  async function getCredentials(account) {
    if (!account?.encrypted_credentials) {
      throw Object.assign(new Error("GitHub credentials are unavailable."), { code: "GITHUB_CREDENTIALS_UNAVAILABLE" });
    }
    const credentials = await decryptJson(account.encrypted_credentials);
    const accessToken = String(credentials?.access_token || "").trim();
    if (!accessToken) {
      throw Object.assign(new Error("GitHub access token is unavailable."), { code: "GITHUB_CREDENTIALS_UNAVAILABLE" });
    }
    return { credentials, accessToken };
  }

  async function request(accessToken, method, path, body, allowNotFound = false) {
    const response = await fetchImpl(GITHUB_API + path, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + accessToken,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Nkwasibwe-IRHCF",
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const payload = await response.json().catch(() => ({}));
    if (allowNotFound && response.status === 404) return null;
    if (!response.ok) {
      const error = new Error(
        response.status === 404
          ? "The GitHub resource was not found or is not accessible."
          : response.status === 403
            ? "GitHub denied this action or its rate limit was reached."
            : "GitHub did not accept the requested repository action."
      );
      error.code = response.status === 404 ? "GITHUB_RESOURCE_NOT_FOUND"
        : response.status === 403 ? "GITHUB_PERMISSION_OR_RATE_LIMIT"
        : "GITHUB_API_ACTION_FAILED";
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  async function loadContext({ account, userId, resourceType, resourceId }) {
    if (String(resourceType || "") !== "github_repository") {
      throw Object.assign(new Error("Only exact GitHub repositories are supported."), { code: "GITHUB_RESOURCE_TYPE_UNSUPPORTED" });
    }
    const repository = parseRepositoryId(resourceId);
    const connected = account?.encrypted_credentials
      ? account
      : await getAccount(account?.id, userId);
    if (!connected || Number(connected.user_id) !== Number(userId) || connected.status !== "active") {
      throw Object.assign(new Error("The connected GitHub account is not active or owned by this user."), { code: "GITHUB_ACCOUNT_NOT_OWNED" });
    }
    const { credentials, accessToken } = await getCredentials(connected);
    const repoData = await request(
      accessToken,
      "GET",
      "/repos/" + encodeURIComponent(repository.owner) + "/" + encodeURIComponent(repository.repo)
    );
    if (String(repoData.full_name || "").toLowerCase() !== repository.fullName.toLowerCase()) {
      throw Object.assign(new Error("GitHub did not verify the exact repository."), { code: "GITHUB_RESOURCE_NOT_VERIFIED" });
    }
    const providerScopes = grantedProviderScopes(credentials, repoData.permissions || {});
    if (!providerScopes.includes("read")) {
      throw Object.assign(new Error("The connected GitHub account does not have sufficient repository permissions."), { code: "GITHUB_REPOSITORY_PERMISSION_DENIED" });
    }
    return { connected, credentials, accessToken, repository, repoData, providerScopes };
  }

  async function verifyResourceAccess({ account, userId, resourceType, resourceId } = {}) {
    try {
      const context = await loadContext({ account, userId, resourceType, resourceId });
      return {
        verified: true,
        providerScopes: context.providerScopes,
        resource: {
          id: context.repoData.full_name,
          name: context.repoData.name,
          private: Boolean(context.repoData.private),
          defaultBranch: context.repoData.default_branch,
          permissions: {
            read: context.repoData.permissions?.pull === true,
            write: context.repoData.permissions?.push === true,
            admin: context.repoData.permissions?.admin === true
          }
        }
      };
    } catch (error) {
      if (error?.code === "GITHUB_RESOURCE_NOT_FOUND" || error?.code === "GITHUB_REPOSITORY_PERMISSION_DENIED") {
        return { verified: false, providerScopes: [] };
      }
      throw error;
    }
  }

  async function executeAction({ grant, action, payload = {} } = {}) {
    const normalizedAction = String(action || "").trim().toLowerCase();
    const requiredScope = ACTION_SCOPE[normalizedAction];
    if (!requiredScope || !Array.isArray(grant?.scopes) || !grant.scopes.includes(requiredScope)) {
      throw Object.assign(new Error("The exact grant does not authorize this GitHub action."), { code: "GITHUB_ACTION_SCOPE_DENIED" });
    }
    const context = await loadContext({
      account: { id: grant.connectedAccountId },
      userId: grant.ownerUserId,
      resourceType: grant.resourceType,
      resourceId: grant.resourceId
    });
    if (!context.providerScopes.includes(requiredScope)) {
      throw Object.assign(new Error("GitHub permissions no longer authorize this action."), { code: "GITHUB_PROVIDER_SCOPE_REVOKED" });
    }
    const base = "/repos/" + encodeURIComponent(context.repository.owner) + "/" + encodeURIComponent(context.repository.repo);

    if (normalizedAction === "read") {
      return {
        repository: {
          fullName: context.repoData.full_name,
          description: context.repoData.description || "",
          defaultBranch: context.repoData.default_branch,
          visibility: context.repoData.visibility || (context.repoData.private ? "private" : "public"),
          archived: Boolean(context.repoData.archived),
          permissions: context.repoData.permissions || {}
        }
      };
    }

    if (normalizedAction === "analyze") {
      const languages = await request(context.accessToken, "GET", base + "/languages");
      const readme = await request(context.accessToken, "GET", base + "/readme", null, true);
      let readmeText = "";
      if (readme?.content && readme.encoding === "base64") {
        readmeText = Buffer.from(readme.content, "base64").toString("utf8").slice(0, MAX_README_CHARS);
      }
      return {
        repository: {
          fullName: context.repoData.full_name,
          defaultBranch: context.repoData.default_branch,
          description: context.repoData.description || ""
        },
        languages,
        readme: readmeText
      };
    }

    if (!["create", "update", "delete"].includes(normalizedAction)) {
      throw Object.assign(new Error("This GitHub action is not supported."), { code: "GITHUB_ACTION_UNSUPPORTED" });
    }
    const filePath = parseFilePath(payload.filePath || payload.path);
    const branch = parseBranch(payload.branch, context.repoData.default_branch);
    const encodedPath = filePath.split("/").map(encodeURIComponent).join("/");
    const fileUrl = base + "/contents/" + encodedPath + "?ref=" + encodeURIComponent(branch);
    const existing = await request(context.accessToken, "GET", fileUrl, null, true);
    const commitMessage = String(payload.commitMessage || "").trim().slice(0, 200);
    if (!commitMessage) {
      throw Object.assign(new Error("A clear commit message is required."), { code: "GITHUB_COMMIT_MESSAGE_REQUIRED" });
    }

    if (normalizedAction === "create") {
      if (existing) throw Object.assign(new Error("The file already exists; use update instead."), { code: "GITHUB_FILE_ALREADY_EXISTS" });
      const content = typeof payload.content === "string" ? payload.content : "";
      if (!content || Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) {
        throw Object.assign(new Error("File content must be between 1 byte and 64 KB."), { code: "GITHUB_FILE_CONTENT_INVALID" });
      }
      const created = await request(context.accessToken, "PUT", base + "/contents/" + encodedPath, {
        message: commitMessage,
        content: Buffer.from(content, "utf8").toString("base64"),
        branch
      });
      return { action: normalizedAction, path: filePath, branch, commitSha: created.commit?.sha || null, url: created.content?.html_url || null };
    }

    if (!existing?.sha) {
      throw Object.assign(new Error("The exact file does not exist in the selected branch."), { code: "GITHUB_FILE_NOT_FOUND" });
    }
    if (normalizedAction === "update") {
      const content = typeof payload.content === "string" ? payload.content : "";
      if (!content || Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) {
        throw Object.assign(new Error("File content must be between 1 byte and 64 KB."), { code: "GITHUB_FILE_CONTENT_INVALID" });
      }
      const updated = await request(context.accessToken, "PUT", base + "/contents/" + encodedPath, {
        message: commitMessage,
        content: Buffer.from(content, "utf8").toString("base64"),
        sha: existing.sha,
        branch
      });
      return { action: normalizedAction, path: filePath, branch, commitSha: updated.commit?.sha || null, url: updated.content?.html_url || null };
    }

    const deleted = await request(context.accessToken, "DELETE", base + "/contents/" + encodedPath, {
      message: commitMessage,
      sha: existing.sha,
      branch
    });
    return { action: normalizedAction, path: filePath, branch, commitSha: deleted.commit?.sha || null };
  }

  return Object.freeze({ verifyResourceAccess, executeAction });
}

module.exports = {
  MAX_FILE_BYTES,
  MAX_README_CHARS,
  parseRepositoryId,
  parseFilePath,
  parseBranch,
  grantedProviderScopes,
  createGitHubAccessAdapter
};
