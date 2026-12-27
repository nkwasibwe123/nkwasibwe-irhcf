"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  scopesFromCredentials,
  safeResource,
  DRIVE_FOLDER_MIME,
  createGoogleDriveAccessAdapter
} = require("./google-drive-access-adapter");

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; }
  };
}

function fixture({ scopes = "https://www.googleapis.com/auth/drive.file", metadata, responses = [] } = {}) {
  const calls = [];
  const account = { id: 4, platform: "drive", encrypted_credentials: "ciphertext" };
  const adapter = createGoogleDriveAccessAdapter({
    pool: { async query() { return { rows: [] }; } },
    getCredentials: async supplied => {
      assert.equal(supplied.id, account.id);
      return { access_token: "server-only-access-token", scope: scopes };
    },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (responses.length) return responses.shift();
      return response(200, metadata || {
        id: "folder_123456",
        name: "IRHCF",
        mimeType: DRIVE_FOLDER_MIME,
        trashed: false,
        capabilities: { canDownload: true, canEdit: true, canDelete: true, canAddChildren: true }
      });
    }
  });
  return { adapter, account, calls };
}

test("Google Drive scopes are derived from the actual OAuth token response, not requested scopes", () => {
  assert.deepEqual(scopesFromCredentials({
    scope: "https://www.googleapis.com/auth/drive.file"
  }), ["read", "analyze", "create", "update", "delete"]);
  assert.deepEqual(scopesFromCredentials({
    scope: "https://www.googleapis.com/auth/drive.metadata.readonly"
  }), ["read"]);
  assert.deepEqual(scopesFromCredentials({ scope: "" }), []);
});

test("Google Drive resource identifiers must be exact and non-wildcard", () => {
  assert.equal(safeResource("drive_file", "file_12345678"), true);
  assert.equal(safeResource("drive_folder", "folder_123456"), true);
  assert.equal(safeResource("drive_folder", "root"), true);
  assert.equal(safeResource("drive_file", "root"), false);
  assert.equal(safeResource("drive_file", "*"), false);
  assert.equal(safeResource("drive_file", "folder/other"), false);
  assert.equal(safeResource("github_repo", "owner/repo"), false);
});

test("resource verification checks exact Drive metadata and intersects real token scopes with capabilities", async () => {
  const { adapter, account, calls } = fixture();
  const result = await adapter.verifyResourceAccess({
    account, resourceType: "drive_folder", resourceId: "folder_123456"
  });
  assert.equal(result.verified, true);
  assert.deepEqual(result.providerScopes, ["read", "analyze", "create"]);
  assert.equal(result.resource.id, "folder_123456");
  assert.match(calls[0].url, /\/files\/folder_123456/);
  assert.equal(calls[0].options.headers.Authorization, "Bearer server-only-access-token");
});

test("Drive file grants expose update and delete only when the exact file capabilities permit them", async () => {
  const file = fixture({ metadata: {
    id: "file_12345678", name: "Notes", mimeType: "text/plain",
    trashed: false, capabilities: { canDownload: true, canEdit: true, canDelete: true }
  } });
  const result = await file.adapter.verifyResourceAccess({
    account: file.account, resourceType: "drive_file", resourceId: "file_12345678"
  });
  assert.equal(result.verified, true);
  assert.deepEqual(result.providerScopes, ["read", "analyze", "update", "delete"]);
});

test("resource verification rejects mismatched type, missing resources and trashed resources", async () => {
  const folder = fixture({ metadata: {
    id: "folder_123456", name: "Folder", mimeType: DRIVE_FOLDER_MIME,
    trashed: false, capabilities: { canAddChildren: true }
  } });
  const wrongType = await folder.adapter.verifyResourceAccess({
    account: folder.account, resourceType: "drive_file", resourceId: "folder_123456"
  });
  assert.equal(wrongType.verified, false);

  const missing = fixture({ responses: [response(404, { error: "not found" })] });
  assert.equal((await missing.adapter.verifyResourceAccess({
    account: missing.account, resourceType: "drive_file", resourceId: "file_12345678"
  })).verified, false);

  const trashed = fixture({ metadata: {
    id: "file_12345678", name: "Old", mimeType: "text/plain", trashed: true,
    capabilities: { canEdit: true, canDelete: true, canDownload: true }
  } });
  assert.equal((await trashed.adapter.verifyResourceAccess({
    account: trashed.account, resourceType: "drive_file", resourceId: "file_12345678"
  })).verified, false);
});

test("Google Drive root alias can be verified only as a folder resource", async () => {
  const { adapter, account } = fixture({ metadata: {
    id: "actual-root-id", name: "My Drive", mimeType: DRIVE_FOLDER_MIME,
    trashed: false, capabilities: { canAddChildren: true, canDownload: true }
  } });
  const result = await adapter.verifyResourceAccess({
    account, resourceType: "drive_folder", resourceId: "root"
  });
  assert.equal(result.verified, true);
  assert.equal(result.resource.id, "actual-root-id");
});

test("Drive create is limited to a granted folder and a safe allowlisted file type", async () => {
  const { adapter, account, calls } = fixture({
    responses: [
      response(200, {
        id: "folder_123456", name: "IRHCF", mimeType: DRIVE_FOLDER_MIME,
        trashed: false, capabilities: { canAddChildren: true, canDownload: true }
      }),
      response(200, { id: "new_file_123456", name: "Notes", mimeType: "text/plain" })
    ]
  });
  const result = await adapter.executeAction({
    account,
    grant: { resourceType: "drive_folder", resourceId: "folder_123456", scopes: ["create"] },
    action: "create",
    payload: { name: "Notes", mimeType: "text/plain" }
  });
  assert.equal(result.id, "new_file_123456");
  assert.equal(calls[1].options.method, "POST");
  assert.deepEqual(JSON.parse(calls[1].options.body).parents, ["folder_123456"]);
  await assert.rejects(() => adapter.executeAction({
    account,
    grant: { resourceType: "drive_folder", resourceId: "folder_123456", scopes: ["create"] },
    action: "create",
    payload: { name: "../unsafe", mimeType: "text/html" }
  }), { code: "GOOGLE_DRIVE_CREATE_PAYLOAD_INVALID" });
});

test("Drive update only changes a file name or description and delete targets one verified file", async () => {
  const fileMetadata = {
    id: "file_12345678", name: "Old name", mimeType: "text/plain",
    trashed: false, capabilities: { canEdit: true, canDelete: true, canDownload: true }
  };
  const update = fixture({ metadata: fileMetadata, responses: [
    response(200, fileMetadata),
    response(200, { id: "file_12345678", name: "New name", mimeType: "text/plain" })
  ] });
  const result = await update.adapter.executeAction({
    account: update.account,
    grant: { resourceType: "drive_file", resourceId: "file_12345678", scopes: ["update"] },
    action: "update",
    payload: { name: "New name" }
  });
  assert.equal(result.name, "New name");
  assert.equal(update.calls[1].options.method, "PATCH");

  const deletion = fixture({ metadata: fileMetadata, responses: [
    response(200, fileMetadata),
    response(204, {})
  ] });
  const deleted = await deletion.adapter.executeAction({
    account: deletion.account,
    grant: { resourceType: "drive_file", resourceId: "file_12345678", scopes: ["delete"] },
    action: "delete",
    payload: {}
  });
  assert.equal(deleted.deleted, true);
  assert.equal(deletion.calls[1].options.method, "DELETE");
});

test("Drive adapter denies actions not covered by actual OAuth scope and grant", async () => {
  const { adapter, account } = fixture({
    scopes: "https://www.googleapis.com/auth/drive.metadata.readonly"
  });
  await assert.rejects(() => adapter.executeAction({
    account,
    grant: { resourceType: "drive_file", resourceId: "file_12345678", scopes: ["delete"] },
    action: "delete",
    payload: {}
  }), { code: "GOOGLE_DRIVE_RESOURCE_NOT_AUTHORIZED" });
});
