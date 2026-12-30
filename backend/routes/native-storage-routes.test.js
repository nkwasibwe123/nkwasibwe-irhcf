"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createNativeFileStorage } = require("../core/native-file-storage");
const { createNativeStorageEncryption } = require("../core/native-storage-encryption");
const { createEncryptedNativeFileStorage } = require("../core/native-encrypted-file-storage");
const { createNativeStorageRouter, statusForStorageError } = require("./native-storage-routes");

async function fixture(t) {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-storage-api-"));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const disk = createNativeFileStorage({ rootDir });
  const encryption = createNativeStorageEncryption({ keyProvider: () => Buffer.alloc(32, 3) });
  const storage = createEncryptedNativeFileStorage({ storage: disk, encryption });
  const app = express();
  app.use("/api/native-storage", createNativeStorageRouter({
    storage,
    authenticateToken(req, res, next) {
      if (req.get("authorization") !== "Bearer test-token") return res.status(401).json({ success: false, code: "AUTH_REQUIRED" });
      req.user = { id: Number(req.get("x-test-user-id") || 1) };
      return next();
    }
  }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { base: `http://127.0.0.1:${server.address().port}/api/native-storage`, disk };
}

test("native storage API requires authentication", async t => {
  const f = await fixture(t);
  const response = await fetch(f.base + "/objects");
  assert.equal(response.status, 401);
});

test("authenticated API uploads, lists and downloads only the signed-in user's files", async t => {
  const f = await fixture(t);
  const upload = await fetch(f.base + "/objects", {
    method: "POST",
    headers: { authorization: "Bearer test-token", "content-type": "application/octet-stream",
      "x-file-name": "hello.txt", "x-file-content-type": "text/plain", "x-test-user-id": "12" },
    body: Buffer.from("hello from api")
  });
  assert.equal(upload.status, 201);
  const body = await upload.json();
  assert.equal(body.object.encrypted, true);

  const list = await fetch(f.base + "/objects", { headers: { authorization: "Bearer test-token", "x-test-user-id": "12" } });
  const listed = await list.json();
  assert.equal(listed.objects.length, 1);
  assert.equal(listed.objects[0].id, body.object.id);

  const download = await fetch(f.base + "/objects/" + body.object.id, { headers: { authorization: "Bearer test-token", "x-test-user-id": "12" } });
  assert.equal(download.status, 200);
  assert.equal(await download.text(), "hello from api");

  const otherUser = await fetch(f.base + "/objects/" + body.object.id, { headers: { authorization: "Bearer test-token", "x-test-user-id": "13" } });
  assert.equal(otherUser.status, 404);
});

test("API ignores client-supplied owner IDs and deletes only within authenticated account", async t => {
  const f = await fixture(t);
  const upload = await fetch(f.base + "/objects", {
    method: "POST",
    headers: { authorization: "Bearer test-token", "content-type": "application/octet-stream",
      "x-file-name": "private.bin", "x-test-user-id": "21", "x-user-id": "22" },
    body: Buffer.from("account scoped")
  });
  const object = (await upload.json()).object;
  const wrong = await fetch(f.base + "/objects/" + object.id, {
    method: "DELETE", headers: { authorization: "Bearer test-token", "x-test-user-id": "22" }
  });
  assert.equal(wrong.status, 404);
  const right = await fetch(f.base + "/objects/" + object.id, {
    method: "DELETE", headers: { authorization: "Bearer test-token", "x-test-user-id": "21" }
  });
  assert.equal(right.status, 200);
});

test("API exposes usage without exposing object bytes", async t => {
  const f = await fixture(t);
  const response = await fetch(f.base + "/usage", { headers: { authorization: "Bearer test-token", "x-test-user-id": "7" } });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.usage.fileCount, 0);
  assert.equal(Object.hasOwn(body.usage, "data"), false);
});

test("rate limiting is enforced when configured", async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-storage-rate-"));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const storage = createNativeFileStorage({ rootDir });
  const app = express();
  app.use("/api/native-storage", createNativeStorageRouter({
    storage,
    authenticateToken(req, res, next) { req.user = { id: 1 }; next(); },
    checkRateLimit: () => ({ allowed: false, retryAfter: 5 })
  }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/native-storage/objects`);
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "5");
});

test("native storage rejects filename validation errors as client errors", () => {
  assert.equal(statusForStorageError({ code: "N_STORAGE_NAME_INVALID" }), 400);
});

test("native storage falls back to a safe download content type", async t => {
  const f = await fixture(t);
  const upload = await fetch(f.base + "/objects", {
    method: "POST",
    headers: { authorization: "Bearer test-token", "content-type": "application/octet-stream",
      "x-file-name": "report.txt", "x-file-content-type": "text/plain; charset=utf-8" },
    body: Buffer.from("safe content type")
  });
  assert.equal(upload.status, 201);
  const object = (await upload.json()).object;
  const download = await fetch(f.base + "/objects/" + object.id, {
    headers: { authorization: "Bearer test-token" }
  });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get("content-type"), "application/octet-stream");
  assert.equal(download.headers.get("x-content-type-options"), "nosniff");
});
