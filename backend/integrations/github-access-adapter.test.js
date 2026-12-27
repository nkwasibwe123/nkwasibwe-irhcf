"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parseRepositoryId, parseFilePath, parseBranch, grantedProviderScopes,
  createGitHubAccessAdapter
} = require("./github-access-adapter");

const repoData = {
  id: 55, full_name: "owner/project", name: "project",
  description: "Test repository", default_branch: "main",
  private: false, visibility: "public", archived: false,
  permissions: { pull: true, push: true, admin: true }
};
const grant = (overrides = {}) => ({
  ownerUserId: 7, connectedAccountId: "12", provider: "github",
  resourceType: "github_repository", resourceId: "owner/project",
  scopes: ["read", "analyze", "create", "update", "delete"],
  ...overrides
});

function fixture({ permissions = repoData.permissions, file = null, failWrite = false } = {}) {
  const calls = [];
  const pool = {
    async query(sql, params) {
      calls.push({ method: "DB", sql: String(sql).trim(), params });
      return { rows: [{
        id: 12, user_id: 7, platform: "github", status: "active",
        external_account_id: "123", display_name: "owner",
        encrypted_credentials: "encrypted"
      }] };
    }
  };
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    calls.push({ method: options.method || "GET", path: parsed.pathname + parsed.search, body: options.body ? JSON.parse(options.body) : null });
    if (parsed.pathname === "/repos/owner/project" && (options.method || "GET") === "GET") {
      return { ok: true, status: 200, async json() { return { ...repoData, permissions }; } };
    }
    if (parsed.pathname === "/repos/owner/project/languages") {
      return { ok: true, status: 200, async json() { return { JavaScript: 2000, Python: 1000 }; } };
    }
    if (parsed.pathname === "/repos/owner/project/readme") {
      return { ok: true, status: 200, async json() {
        return { encoding: "base64", content: Buffer.from("# Project README", "utf8").toString("base64") };
      } };
    }
    if (parsed.pathname.startsWith("/repos/owner/project/contents/")) {
      if (options.method === "GET") {
        return file
          ? { ok: true, status: 200, async json() { return file; } }
          : { ok: false, status: 404, async json() { return { message: "Not Found" }; } };
      }
      if (options.method === "PUT") {
        if (failWrite) return { ok: false, status: 403, async json() { return { message: "Forbidden" }; } };
        return { ok: true, status: 201, async json() {
          return { content: { html_url: "https://github.com/owner/project/blob/main/docs/a.md" }, commit: { sha: "commit-1" } };
        } };
      }
      if (options.method === "DELETE") {
        return { ok: true, status: 200, async json() { return { commit: { sha: "delete-commit" } }; } };
      }
    }
    return { ok: false, status: 404, async json() { return {}; } };
  };
  const adapter = createGitHubAccessAdapter({
    pool,
    decryptJson: async value => {
      assert.equal(value, "encrypted");
      return { access_token: "private-token", scope: "public_repo read:user user:email" };
    },
    fetchImpl
  });
  return { adapter, calls };
}

test("repository, file path and branch parsers reject ambiguous or dangerous values", () => {
  assert.deepEqual(parseRepositoryId("owner/project"), { owner: "owner", repo: "project", fullName: "owner/project" });
  assert.throws(() => parseRepositoryId("https://github.com/owner/project"), { code: "GITHUB_RESOURCE_ID_INVALID" });
  assert.throws(() => parseFilePath("../secrets.txt"), { code: "GITHUB_FILE_PATH_INVALID" });
  assert.throws(() => parseFilePath(".github/workflows/steal.yml"), { code: "GITHUB_FILE_PATH_INVALID" });
  assert.throws(() => parseBranch("../main", "main"), { code: "GITHUB_BRANCH_INVALID" });
});

test("provider scopes intersect OAuth scope with exact repository permissions", () => {
  assert.deepEqual(grantedProviderScopes({ scope: "public_repo" }, { pull: true, push: false, admin: false }), ["read", "analyze"]);
  assert.deepEqual(grantedProviderScopes({ scope: "public_repo" }, { pull: true, push: true, admin: false }), ["read", "analyze", "create", "update"]);
  assert.deepEqual(grantedProviderScopes({ scope: "public_repo" }, { pull: true, push: true, admin: true }), ["read", "analyze", "create", "update", "delete"]);
  assert.deepEqual(grantedProviderScopes({ scope: "read:user" }, { pull: true, push: true, admin: true }), []);
});

test("resource verification binds one exact GitHub repository and actual permissions", async () => {
  const { adapter } = fixture();
  const result = await adapter.verifyResourceAccess({
    account: { id: 12 }, userId: 7,
    resourceType: "github_repository", resourceId: "owner/project"
  });
  assert.equal(result.verified, true);
  assert.deepEqual(result.providerScopes, ["read", "analyze", "create", "update", "delete"]);
  assert.equal(result.resource.id, "owner/project");
});

test("resource verification fails closed when the provider does not grant repository read", async () => {
  const { adapter } = fixture({ permissions: { pull: false, push: false, admin: false } });
  const result = await adapter.verifyResourceAccess({
    account: { id: 12 }, userId: 7,
    resourceType: "github_repository", resourceId: "owner/project"
  });
  assert.equal(result.verified, false);
  assert.deepEqual(result.providerScopes, []);
});

test("read and analyze return repository metadata without exposing credentials", async () => {
  const { adapter } = fixture();
  const read = await adapter.executeAction({ grant: grant(), action: "read" });
  assert.equal(read.repository.fullName, "owner/project");
  assert.equal(read.repository.defaultBranch, "main");
  assert.equal(JSON.stringify(read).includes("private-token"), false);
  const analyze = await adapter.executeAction({ grant: grant(), action: "analyze" });
  assert.equal(analyze.readme, "# Project README");
  assert.deepEqual(analyze.languages, { JavaScript: 2000, Python: 1000 });
});

test("create action writes only a bounded text file to the exact granted repository", async () => {
  const { adapter, calls } = fixture();
  const result = await adapter.executeAction({
    grant: grant(), action: "create",
    payload: { filePath: "docs/notes.md", content: "hello", branch: "main", commitMessage: "Add notes" }
  });
  assert.equal(result.commitSha, "commit-1");
  const write = calls.find(call => call.method === "PUT");
  assert.equal(write.path, "/repos/owner/project/contents/docs/notes.md");
  assert.equal(Buffer.from(write.body.content, "base64").toString("utf8"), "hello");
});

test("update and delete actions require an existing exact file", async () => {
  const { adapter, calls } = fixture({ file: { sha: "file-sha" } });
  const updated = await adapter.executeAction({
    grant: grant(), action: "update",
    payload: { filePath: "docs/notes.md", content: "updated", branch: "main", commitMessage: "Update notes" }
  });
  assert.equal(updated.commitSha, "commit-1");
  const deleted = await adapter.executeAction({
    grant: grant(), action: "delete",
    payload: { filePath: "docs/notes.md", branch: "main", commitMessage: "Remove notes" }
  });
  assert.equal(deleted.commitSha, "delete-commit");
  assert.ok(calls.some(call => call.method === "DELETE"));
});

test("dangerous workflow paths and provider-denied writes never execute", async () => {
  const { adapter, calls } = fixture();
  await assert.rejects(() => adapter.executeAction({
    grant: grant(), action: "create",
    payload: { filePath: ".github/workflows/unsafe.yml", content: "x", commitMessage: "No" }
  }), { code: "GITHUB_FILE_PATH_INVALID" });
  assert.equal(calls.some(call => call.method === "PUT"), false);

  const denied = fixture({ failWrite: true });
  await assert.rejects(() => denied.adapter.executeAction({
    grant: grant(), action: "create",
    payload: { filePath: "docs/notes.md", content: "hello", commitMessage: "Add notes" }
  }), { code: "GITHUB_PERMISSION_OR_RATE_LIMIT" });
});
