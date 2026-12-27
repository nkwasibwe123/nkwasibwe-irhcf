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
