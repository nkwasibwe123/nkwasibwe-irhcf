"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  cleanRelativePath,
  cleanCandidatePath,
  createSoftwareFactoryRepositoryAdapter
} = require("./software-factory-repository-adapter");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-repo-adapter-test-"));
  const candidates = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-candidates-test-"));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(candidates, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(root, "backend", "core"), { recursive: true });
  await fs.mkdir(path.join(root, "public"), { recursive: true });
  await fs.writeFile(path.join(root, "backend", "core", "engine.js"), "module.exports = { run() { return 'safe'; } };");
  await fs.writeFile(path.join(root, "backend", "core", "engine.test.js"), "const engine = require('./engine');");
  await fs.writeFile(path.join(root, "backend", ".env"), "SECRET=do-not-read");
  await fs.writeFile(path.join(root, "package.json"), '{"name":"fixture"}');
  return { root, candidates, adapter: createSoftwareFactoryRepositoryAdapter({ repositoryRoot: root, candidateRoot: candidates }) };
}

test("repository adapter lists and reads bounded source files with content hashes", async t => {
  const { adapter } = await fixture(t);
  const files = await adapter.listFiles();
  assert.ok(files.some(item => item.path === "backend/core/engine.js"));
  assert.ok(!files.some(item => item.path.includes(".env")));
  const file = await adapter.readFile("backend/core/engine.js");
  assert.match(file.content, /return 'safe'/);
  assert.match(file.sha256, /^[a-f0-9]{64}$/);
});

test("repository adapter rejects traversal, absolute paths, hidden files and secrets", async () => {
  for (const value of ["../package.json", "/etc/passwd", "backend/../package.json", "backend/.env", "backend/core/id_rsa", "node_modules/pkg/index.js"]) {
    assert.throws(() => cleanRelativePath(value));
  }
  assert.equal(cleanCandidatePath("src/components/App.jsx"), "src/components/App.jsx");
  assert.throws(() => cleanCandidatePath("../escape.js"));
  assert.throws(() => cleanCandidatePath("src/.env"));
});

test("repository adapter searches source and returns bounded excerpts", async t => {
  const { adapter } = await fixture(t);
  const matches = await adapter.searchText("engine run safe");
  assert.ok(matches.some(item => item.path === "backend/core/engine.js"));
  assert.ok(matches[0].excerpt.length <= 900);
  const context = await adapter.getContext({ task: "engine" });
  assert.ok(context.inventory.length >= 2);
  assert.ok(context.excerpts.length <= 6);
  assert.ok(context.excerpts.some(item => item.path === "backend/core/engine.js"));
});

test("candidate files are staged outside the repository and never mutate source files", async t => {
  const { root, candidates, adapter } = await fixture(t);
  const original = await fs.readFile(path.join(root, "backend/core/engine.js"), "utf8");
  const staged = await adapter.stageCandidateFiles({
    taskId: "build-1",
    files: [{ path: "backend/core/engine.js", content: "module.exports = 'candidate';" }]
  });
  assert.equal(staged.isolated, true);
  assert.equal(staged.productionRepositoryModified, false);
  assert.ok(staged.workspacePath.startsWith(candidates));
  assert.equal(await fs.readFile(path.join(root, "backend/core/engine.js"), "utf8"), original);
  assert.equal(await fs.readFile(path.join(staged.workspacePath, "backend/core/engine.js"), "utf8"), "module.exports = 'candidate';");
});

test("candidate staging rejects unsafe paths and oversized manifests", async t => {
  const { adapter } = await fixture(t);
  await assert.rejects(() => adapter.stageCandidateFiles({
    taskId: "unsafe",
    files: [{ path: "../server.js", content: "bad" }]
  }));
  await assert.rejects(() => adapter.stageCandidateFiles({
    taskId: "too-many",
    files: Array.from({ length: 101 }, (_, i) => ({ path: "backend/core/f" + i + ".js", content: "" }))
  }));
});

test("candidate patch stages verified base files and edits without touching repository", async t => {
  const { root, candidates, adapter } = await fixture(t);
  const base = await adapter.readFile("backend/core/engine.js");
  const original = base.content;
  const changed = "module.exports = { run() { return 'candidate'; } };";
  const staged = await adapter.stageCandidatePatch({
    taskId: "patch-1",
    baseFiles: [{ path: base.path, sha256: base.sha256 }],
    changes: [{ path: base.path, expectedSha256: base.sha256, content: changed },
      { path: "backend/core/new-module.js", expectedSha256: null, content: "module.exports = true;" }]
  });
  assert.equal(staged.isolated, true);
  assert.equal(staged.productionRepositoryModified, false);
  assert.equal(staged.baseFileCount, 1);
  assert.equal(staged.changedFileCount, 2);
  assert.ok(staged.workspacePath.startsWith(candidates));
  assert.equal(await fs.readFile(path.join(staged.workspacePath, base.path), "utf8"), changed);
  assert.equal(await fs.readFile(path.join(staged.workspacePath, "backend/core/new-module.js"), "utf8"), "module.exports = true;");
  assert.equal(await fs.readFile(path.join(root, base.path), "utf8"), original);
});

test("candidate patch refuses stale hashes and files changed since inspection", async t => {
  const { root, adapter } = await fixture(t);
  const base = await adapter.readFile("backend/core/engine.js");
  await assert.rejects(() => adapter.stageCandidatePatch({
    taskId: "stale",
    baseFiles: [{ path: base.path, sha256: "0".repeat(64) }],
    changes: [{ path: base.path, expectedSha256: base.sha256, content: "unsafe" }]
  }), error => error.code === "SF_PATCH_STALE_BASE");
  await fs.writeFile(path.join(root, base.path), "externally changed");
  await assert.rejects(() => adapter.stageCandidatePatch({
    taskId: "stale-change",
    baseFiles: [{ path: base.path, sha256: base.sha256 }],
    changes: [{ path: base.path, expectedSha256: base.sha256, content: "unsafe" }]
  }), error => error.code === "SF_PATCH_STALE_BASE");
});

test("candidate patch requires explicit null hash for new files and rejects overwrite", async t => {
  const { adapter } = await fixture(t);
  await assert.rejects(() => adapter.stageCandidatePatch({
    taskId: "new-file",
    baseFiles: [],
    changes: [{ path: "backend/core/new-module.js", content: "module.exports = 1;" }]
  }), error => error.code === "SF_PATCH_NEW_FILE_EXPECTATION_REQUIRED");
  await assert.rejects(() => adapter.stageCandidatePatch({
    taskId: "overwrite",
    baseFiles: [],
    changes: [{ path: "backend/core/engine.js", expectedSha256: null, content: "overwrite" }]
  }), error => error.code === "SF_PATCH_FILE_EXISTS");
});


test("candidate workspace cleanup is constrained to generated workspace identifiers", async t => {
  const { candidates, adapter } = await fixture(t);
  const staged = await adapter.stageCandidateFiles({ taskId: "cleanup", files: [{ path: "src/main.js", content: "module.exports = 1;" }] });
  assert.equal(await fs.stat(staged.workspacePath).then(() => true), true);
  await adapter.discardCandidate(staged.workspaceId);
  await assert.rejects(() => fs.stat(staged.workspacePath), error => error.code === "ENOENT");
  await assert.rejects(() => adapter.discardCandidate("../escape"), error => error.code === "SF_CANDIDATE_ID_INVALID");
  assert.equal((await fs.readdir(candidates)).length, 0);
});


test("reads only bounded manifest files from an isolated candidate workspace", async t => {
  const { adapter, root, candidates } = await fixture(t);
  const original = await adapter.readFile("backend/core/engine.js");
  const staged = await adapter.stageCandidatePatch({
    taskId: "read",
    baseFiles: [{ path: original.path, sha256: original.sha256 }],
    changes: [
      { path: original.path, expectedSha256: original.sha256, content: "module.exports = 2;" },
      { path: "backend/core/new.test.js", expectedSha256: null, content: "require('./engine');" }
    ]
  });
  const files = await adapter.readCandidateFiles(staged.workspaceId, staged.files);
  assert.equal(files.length, 2);
  assert.equal(files.find(file => file.name === "backend/core/engine.js").content, "module.exports = 2;");
  assert.equal(files.find(file => file.name === "backend/core/new.test.js").content, "require('./engine');");
  assert.equal(await fs.readFile(path.join(root, "backend/core/engine.js"), "utf8"), "module.exports = { run() { return 'safe'; } };");
  await assert.rejects(() => adapter.readCandidateFiles("../escape", staged.files), error => error.code === "SF_CANDIDATE_ID_INVALID");
  assert.equal((await fs.readdir(candidates)).length, 1);
});


test("repository context supplies hashes for inspected inventory files and marks uninspected files", async t => {
  const { adapter } = await fixture(t);
  const context = await adapter.getContext({ task: "engine test" });
  const engine = context.inventory.find(item => item.path === "backend/core/engine.js");
  const hidden = context.inventory.find(item => item.path.includes(".env"));
  assert.equal(engine.inspected, true);
  assert.match(engine.sha256, /^[a-f0-9]{64}$/);
  assert.equal(hidden, undefined);
  assert.ok(context.excerpts.some(item => item.path === "backend/core/engine.js"));
  assert.equal(context.limits.maxContextFiles, 12);
  assert.equal(context.limits.maxContextBytes, 96 * 1024);
});


test("staged candidate manifest lists each final workspace path exactly once", async t => {
  const { adapter, root } = await fixture(t);
  const original = await adapter.readFile("backend/core/engine.js");
  const staged = await adapter.stageCandidatePatch({
    taskId: "unique-manifest",
    baseFiles: [{ path: original.path, sha256: original.sha256 }],
    changes: [
      { path: original.path, expectedSha256: original.sha256, content: "module.exports = 'updated';" },
      { path: "backend/core/new.test.js", expectedSha256: null, content: "require('node:assert');" }
    ]
  });
  assert.equal(staged.files.length, 2);
  assert.equal(new Set(staged.files.map(file => file.path)).size, 2);
  const finalFiles = await adapter.readCandidateFiles(staged.workspaceId, staged.files);
  assert.equal(finalFiles.length, 2);
  assert.equal(finalFiles.find(file => file.name === original.path).content, "module.exports = 'updated';");
  assert.equal(await fs.readFile(path.join(root, original.path), "utf8"), original.content);
});
