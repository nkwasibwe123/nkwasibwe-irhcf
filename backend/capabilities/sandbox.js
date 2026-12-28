"use strict";

const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { promisify } = require("util");
const execFileAsync = promisify(execFile);

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const SANDBOX_PREFIX = "irhcf-sandbox-";
const MAX_FILES = 100;
const MAX_FILE_BYTES = 500000;
const MAX_TOTAL_FILE_BYTES = 5_000_000;

function validateFiles(files, entry = null) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error("Sandbox requires at least one file.");
  }

  if (files.length > MAX_FILES) {
    throw new Error("Sandbox file limit exceeded.");
  }

  const names = new Set();
  let totalFileBytes = 0;

  for (const file of files) {
    const name = String(file?.name || "");

    const parts = name.split("/");
    if (
      !name ||
      name.length > 240 ||
      name.includes("\\") ||
      parts.some(part => !part || part === "." || part === ".." || !SAFE_NAME.test(part))
    ) {
      throw new Error("Unsafe sandbox file name.");
    }
    if (parts.some(part => part.startsWith("."))) {
      throw new Error("Hidden sandbox files are not allowed.");
    }
    if (
      /(^|\/)(node_modules|\.git|\.env|\.secrets|secrets|credentials|private|coverage|dist|build)(\/|$)/i.test(name) ||
      /(^|\/)(id_rsa|.*\.(pem|key|p12|pfx))$/i.test(name)
    ) {
      throw new Error("Restricted sandbox file path.");
    }

    if (names.has(name)) {
      throw new Error("Duplicate sandbox file name.");
    }
    names.add(name);

    const fileBytes = Buffer.byteLength(String(file?.content || ""), "utf8");
    if (fileBytes > MAX_FILE_BYTES) {
      throw new Error("Sandbox file is too large.");
    }
    totalFileBytes += fileBytes;
    if (totalFileBytes > MAX_TOTAL_FILE_BYTES) {
      throw new Error("Sandbox total file size limit exceeded.");
    }
  }

  if (entry !== null && entry !== undefined && entry !== "") {
    const entryName = String(entry);
    if (entryName.includes("\\") || entryName.split("/").some(part => !part || part === "." || part === ".." || !SAFE_NAME.test(part)) || !names.has(entryName)) {
      throw new Error("Sandbox entry must name one of the supplied files.");
    }
  }
}

async function buildSandbox({ files, entry = null } = {}) {
  validateFiles(files, entry);

  const id = crypto.randomBytes(12).toString("hex");
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), `${SANDBOX_PREFIX}${id}-`)
  );

  try {
    for (const file of files) {
      const target = path.resolve(root, file.name);
      const relative = path.relative(root, target);
      if (!relative || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
        throw new Error("Sandbox file path escaped its workspace.");
      }
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, String(file.content || ""), { encoding: "utf8", flag: "wx" });
    }

    const javascriptFiles = files.filter((file) => /\.m?js$/.test(file.name));

    for (const file of javascriptFiles) {
      await execFileAsync(
        process.execPath,
        ["--check", path.join(root, file.name)],
        { timeout: 15000, windowsHide: true }
      );
    }

    return {
      id,
      root,
      entry: entry || javascriptFiles[0]?.name || null,
      validatedFiles: files.map((file) => file.name),
      syntaxChecked: javascriptFiles.map((file) => file.name),
      promotion: "NOT_APPROVED"
    };
  } catch (error) {
    try {
      await cleanupSandbox(root);
    } catch {
      // Preserve the original validation error.
    }

    error.code = "SANDBOX_VALIDATION_FAILED";
    throw error;
  }
}

async function cleanupSandbox(root) {
  if (!root || typeof root !== "string") return false;

  const resolvedRoot = path.resolve(root);
  const resolvedTemp = path.resolve(os.tmpdir());
  const parent = path.dirname(resolvedRoot);
  const base = path.basename(resolvedRoot);

  if (
    parent !== resolvedTemp ||
    !base.startsWith(SANDBOX_PREFIX) ||
    base.length <= SANDBOX_PREFIX.length
  ) {
    return false;
  }

  await fs.rm(resolvedRoot, { recursive: true, force: true });
  return true;
}

module.exports = {
  validateFiles,
  buildSandbox,
  cleanupSandbox
};
