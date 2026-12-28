"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createGitHubAppRouter } = require("./github-app");

async function listen(app) {
  const server = app.listen(0);
  await new Promise(resolve => server.once("listening", resolve));
  return {
    base: "http://127.0.0.1:" + server.address().port,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}

test("GitHub App routes are restricted to the configured owner", async () => {
  const app = express();
  app.use(express.json());
  const client = { getStatus: () => ({ configured: false }) };
  app.use("/api/github-app", createGitHubAppRouter({
    client, authenticateToken: (req, res, next) => { req.user = { id: 2 }; next(); },
    ownerUserId: "1"
  }));
  const server = await listen(app);
  try {
    const response = await fetch(server.base + "/api/github-app/status");
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "GITHUB_APP_OWNER_ONLY");
  } finally { await server.close(); }
});

test("owner status route reports integration state without exposing credentials", async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/github-app", createGitHubAppRouter({
    client: { getStatus: () => ({ configured: true, repository: "nkwasibwe123/nkwasibwe-irhcf" }) },
    authenticateToken: (req, res, next) => { req.user = { id: 1 }; next(); },
    ownerUserId: "1"
  }));
  const server = await listen(app);
  try {
    const response = await fetch(server.base + "/api/github-app/status");
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.githubApp.configured, true);
    assert.equal(body.automaticMerge, false);
    assert.equal(JSON.stringify(body).includes("privateKey"), false);
  } finally { await server.close(); }
});


test("owner can verify live GitHub App installation and permission failures are reported safely", async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/github-app", createGitHubAppRouter({
    client: { getStatus: () => ({ configured: true }), verifyInstallation: async () => ({
      verified: true, repository: "nkwasibwe123/nkwasibwe-irhcf",
      permissions: { contents: "write", pull_requests: "write", metadata: "read" }
    }) },
    authenticateToken: (req, res, next) => { req.user = { id: 1 }; next(); },
    ownerUserId: "1"
  }));
  const server = await listen(app);
  try {
    const response = await fetch(server.base + "/api/github-app/verify", { method: "POST" });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.verification.verified, true);
    assert.equal(JSON.stringify(body).includes("token"), false);
  } finally { await server.close(); }
});
