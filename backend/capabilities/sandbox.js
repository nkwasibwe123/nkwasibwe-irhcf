"use strict";

const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { promisify } = require("util");
const execFileAsync = promisify(execFile);

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const SANDBOX_PREFIX = "irhcf-sandbox-";
const MAX_FILES = 100;
const MAX_FILE_BYTES = 500000;

function isSafeRelativeName(name) {
  if (typeof name !== "string" || !name || name.length > 240 ||
      name.startsWith("/") || name.includes(String.fromCharCode(92)) || /^[A-Za-z]:/.test(name)) return false;
  return name.split("/").every(segment =>
    SAFE_SEGMENT.test(segment) && !segment.startsWith(".") &&
    !["node_modules", ".git"].includes(segment.toLowerCase()));
}

function validateFiles(files, entry = null) {
  if (!Array.isArray(files) || files.length === 0) throw new Error("Sandbox requires at least one file.");
  if (files.length > MAX_FILES) throw new Error("Sandbox file limit exceeded.");
  const names = new Set();
  for (const file of files) {
    const name = String(file?.name || "");
    const normalized = name.toLowerCase();
    if (!isSafeRelativeName(name)) throw new Error("Unsafe sandbox relative file path.");
    if (names.has(normalized)) throw new Error("Duplicate sandbox file name.");
    names.add(normalized);
    if (typeof file?.content !== "string" || Buffer.byteLength(file.content, "utf8") > MAX_FILE_BYTES) {
      throw new Error("Sandbox file is missing text content or is too large.");
    }
  }
  if (entry !== null && entry !== undefined && entry !== "") {
    const entryName = String(entry);
    if (!isSafeRelativeName(entryName) || !names.has(entryName.toLowerCase())) {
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
      if (!target.startsWith(root + path.sep)) throw new Error("Sandbox file escaped its workspace.");
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(
        target,
        file.content,
        { encoding: "utf8", flag: "wx" }
      );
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
