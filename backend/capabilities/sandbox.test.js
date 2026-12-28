"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const {
  validateFiles,
  buildSandbox,
  cleanupSandbox
} = require("./sandbox");

test("sandbox accepts a valid JavaScript file and cleans it up", async () => {
  const sandbox = await buildSandbox({
    files: [{ name: "index.js", content: '"use strict";\nmodule.exports = 1;\n' }],
    entry: "index.js"
  });

  try {
    assert.equal(sandbox.entry, "index.js");
    assert.deepEqual(sandbox.syntaxChecked, ["index.js"]);
    assert.equal(sandbox.promotion, "NOT_APPROVED");
    await fs.access(path.join(sandbox.root, "index.js"));
  } finally {
    assert.equal(await cleanupSandbox(sandbox.root), true);
  }

  await assert.rejects(fs.access(sandbox.root));
});

test("sandbox rejects traversal, hidden files, duplicates and invalid entries", () => {
  assert.throws(
    () => validateFiles([{ name: "../escape.js", content: "" }]),
    /Unsafe sandbox file name/
  );
  assert.throws(
    () => validateFiles([{ name: ".env", content: "secret" }]),
    /Unsafe sandbox file name|Hidden sandbox files/
  );
  assert.throws(
    () => validateFiles([
      { name: "same.js", content: "" },
      { name: "same.js", content: "" }
    ]),
    /Duplicate sandbox file name/
  );
  assert.throws(
    () => validateFiles([{ name: "index.js", content: "" }], "../outside.js"),
    /entry must name one of the supplied files/
  );
  assert.throws(
    () => validateFiles([{ name: "index.js", content: "" }], "missing.js"),
    /entry must name one of the supplied files/
  );
});

test("sandbox path segments match the runner's bounded filename policy", () => {
  for (const name of ["-leading.js", ".gitignore", "a".repeat(101) + ".js", "backend/" + "b".repeat(101) + ".js"]) {
    assert.throws(() => validateFiles([{ name, content: "" }]), /Unsafe sandbox file name/);
  }
  validateFiles([{ name: "backend/core/engine.test.js", content: "" }]);
});

test("sandbox accepts safe nested source and test paths while rejecting nested traversal and secrets", async () => {
  const files = [
    { name: "backend/core/engine.js", content: "module.exports = 1;" },
    { name: "backend/core/engine.test.js", content: "const engine = require('./engine');" }
  ];
  validateFiles(files);
  const sandbox = await buildSandbox({ files });
  try {
    assert.equal(await fs.readFile(path.join(sandbox.root, "backend/core/engine.js"), "utf8"), "module.exports = 1;");
    assert.deepEqual(sandbox.syntaxChecked, ["backend/core/engine.js", "backend/core/engine.test.js"]);
  } finally {
    await cleanupSandbox(sandbox.root);
  }
  for (const name of ["backend/../escape.js", "backend/.env", "backend/node_modules/pkg.js", "backend/.git/config"]) {
    assert.throws(
      () => validateFiles([{ name, content: "x" }]),
      /Unsafe sandbox file name|Hidden sandbox files|Restricted sandbox file path/
    );
  }
});

test("sandbox enforces file count and per-file size limits", () => {
  assert.throws(
    () => validateFiles(Array.from({ length: 101 }, (_, i) => ({
      name: `file-${i}.txt`,
      content: ""
    }))),
    /file limit exceeded/
  );
  assert.throws(
    () => validateFiles([{ name: "large.txt", content: "x".repeat(500001) }]),
    /file is too large/
  );
});

test("sandbox enforces aggregate source byte limit", () => {
  const files = Array.from({ length: 10 }, (_, index) => ({
    name: `part-${index}.txt`,
    content: "x".repeat(500000)
  }));
  files.push({ name: "overflow.txt", content: "x" });
  assert.throws(
    () => validateFiles(files),
    /total file size limit exceeded/
  );
});

test("syntax failure removes the temporary sandbox before rejecting", async () => {
  const before = new Set(
    (await fs.readdir(os.tmpdir())).filter((name) => name.startsWith("irhcf-sandbox-"))
  );
  let caught;
  try {
    await buildSandbox({
      files: [{ name: "broken.js", content: "function { this is not valid javascript" }]
    });
  } catch (error) {
    caught = error;
  }

  assert.ok(caught, "invalid JavaScript should fail validation");
  assert.equal(caught.code, "SANDBOX_VALIDATION_FAILED");
  assert.match(caught.message, /SyntaxError|Unexpected token|Function statements require a function name/i);

  const after = (await fs.readdir(os.tmpdir()))
    .filter((name) => name.startsWith("irhcf-sandbox-"));
  assert.deepEqual(
    after.filter((name) => !before.has(name)),
    [],
    "failed validation should not leave a new sandbox directory behind"
  );
});

test("cleanup refuses paths outside its dedicated temp-directory namespace", async () => {
  const unrelated = await fs.mkdtemp(path.join(os.tmpdir(), "unrelated-irhcf-test-"));
  try {
    assert.equal(await cleanupSandbox(unrelated), false);
    await fs.access(unrelated);
  } finally {
    await fs.rm(unrelated, { recursive: true, force: true });
  }
});
