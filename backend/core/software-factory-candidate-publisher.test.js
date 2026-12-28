"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createSoftwareFactoryCandidatePublisher } = require("./software-factory-candidate-publisher");

const BASE_SHA = "a".repeat(40);
const BRANCH_SHA = "b".repeat(40);

function fixture({ existingBranch = false, verified = true, existingFiles = {} } = {}) {
  const calls = [];
  let branchExists = existingBranch;
  const files = { ...existingFiles };
  const githubClient = {
    async verifyInstallation() { calls.push(["verify"]); return { verified }; },
    async getRepository() { calls.push(["repo"]); return { default_branch: "main" }; },
    async getBranchRef({ branch }) {
      calls.push(["ref", branch]);
      return { object: { sha: branch === "main" ? BASE_SHA : (branchExists ? BRANCH_SHA : BASE_SHA) } };
    },
    async createBranch(input) {
      calls.push(["branch", input]);
      if (branchExists) throw Object.assign(new Error("already exists"), { status: 422 });
      branchExists = true;
      return { ref: "refs/heads/" + input.branch };
    },
    async getFile({ path, ref }) {
      calls.push(["getFile", path, ref]);
      return files[path] || null;
    },
    async putFile(input) {
      calls.push(["putFile", input]);
      files[input.path] = { sha: "blob-" + input.path, content: Buffer.from(input.content).toString("base64") };
      return { commit: { sha: "c".repeat(40) } };
    },
    async createPullRequest(input) {
      calls.push(["pr", input]);
      return { number: 123, html_url: "https://github.com/nkwasibwe123/nkwasibwe-irhcf/pull/123", draft: true };
    }
  };
  const repositoryAdapter = {
    async readCandidateFiles(candidateId, manifest) {
      calls.push(["read", candidateId, manifest.length]);
      return [
        { name: "backend/core/sample.js", content: "module.exports = 2;\n" },
        { name: "backend/core/new.js", content: "module.exports = 3;\n" }
      ];
    }
  };
  return { calls, githubClient, repositoryAdapter };
}

const candidate = {
  status: "staged_for_review",
  candidateId: "candidate_12345678-1234-1234-1234-123456789012",
  files: [{ path: "backend/core/sample.js" }, { path: "backend/core/new.js" }]
};

test("publishes a statically validated candidate as a draft PR without merging or deploying", async () => {
  const { calls, githubClient, repositoryAdapter } = fixture({
    existingFiles: {
      "backend/core/sample.js": { sha: "old-blob-sha", content: Buffer.from("module.exports = 1;\n").toString("base64") }
    }
  });
  const publisher = createSoftwareFactoryCandidatePublisher({ githubClient, repositoryAdapter });
  const result = await publisher.publish({
    taskId: 42,
    metadata: { researchReviewTaskId: "d".repeat(64), researchSourceUrl: "https://arxiv.org/abs/2601.12345" },
    candidate,
    validation: { status: "static_checks_passed_sandbox_blocked", staticChecksExecuted: true, testsExecuted: false, sandboxExecuted: false }
  });
  assert.equal(result.status, "draft_pr_created");
  assert.equal(result.pullRequestNumber, 123);
  assert.equal(result.draft, true);
  assert.equal(result.merged, false);
  assert.equal(result.deployed, false);
  const branch = calls.find(call => call[0] === "branch")[1];
  assert.equal(branch.fromSha, BASE_SHA);
  const writes = calls.filter(call => call[0] === "putFile").map(call => call[1]);
  assert.equal(writes.length, 2);
  assert.equal(writes.find(item => item.path.endsWith("sample.js")).sha, "old-blob-sha");
  assert.equal(writes.find(item => item.path.endsWith("new.js")).sha, null);
  const pr = calls.find(call => call[0] === "pr")[1];
  assert.equal(pr.draft, undefined);
  assert.match(pr.body, /not executed or not verified/);
  assert.match(pr.body, /not auto-merged/);
});

test("blocks publication when static checks have not passed", async () => {
  const { calls, githubClient, repositoryAdapter } = fixture();
  const publisher = createSoftwareFactoryCandidatePublisher({ githubClient, repositoryAdapter });
  const result = await publisher.publish({
    taskId: 43, candidate,
    validation: { status: "static_failed", staticChecksExecuted: true }
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.code, "SF_PUBLISH_STATIC_CHECKS_REQUIRED");
  assert.equal(calls.length, 0);
});

test("blocks when GitHub App installation or write permissions cannot be verified", async () => {
  const { calls, githubClient, repositoryAdapter } = fixture({ verified: false });
  const publisher = createSoftwareFactoryCandidatePublisher({ githubClient, repositoryAdapter });
  const result = await publisher.publish({
    taskId: 44, candidate,
    validation: { status: "passed", staticChecksExecuted: true, testsExecuted: true, sandboxExecuted: true }
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.code, "SF_GITHUB_APP_NOT_VERIFIED");
  assert.deepEqual(calls.map(call => call[0]), ["verify"]);
});

test("retries an existing candidate branch and still opens the draft PR", async () => {
  const files = {
    "backend/core/sample.js": { sha: "sha-1", content: Buffer.from("module.exports = 2;\n").toString("base64") },
    "backend/core/new.js": { sha: "sha-2", content: Buffer.from("module.exports = 3;\n").toString("base64") }
  };
  const { calls, githubClient, repositoryAdapter } = fixture({ existingBranch: true, existingFiles: files });
  const publisher = createSoftwareFactoryCandidatePublisher({ githubClient, repositoryAdapter });
  const result = await publisher.publish({
    taskId: 45, candidate,
    validation: { status: "static_checks_passed_sandbox_blocked", staticChecksExecuted: true }
  });
  assert.equal(result.status, "draft_pr_created");
  assert.equal(result.filesPublished, 0);
  assert.ok(calls.some(call => call[0] === "pr"));
});
