"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");

const DEFAULTS = Object.freeze({
  maxFiles: 300,
  maxFileBytes: 256 * 1024,
  maxScanBytes: 2 * 1024 * 1024,
  maxContextFiles: 12,
  maxContextBytes: 96 * 1024,
  maxCandidateFiles: 100,
  maxCandidateFileBytes: 500 * 1024,
  maxCandidateBytes: 5 * 1024 * 1024
});

const ALLOWED_ROOTS = Object.freeze(["backend", "public", "scripts", "sandbox-runner"]);
const ALLOWED_ROOT_FILES = new Set(["package.json", "README.md", "server.js", "app.js", "index.html"]);
const SOURCE_EXTENSIONS = new Set([
  ".js", ".cjs", ".mjs", ".ts", ".tsx", ".jsx", ".json", ".md",
  ".html", ".css", ".sql", ".py", ".yml", ".yaml", ".sh"
]);
const DENIED_PARTS = new Set([
  ".git", "node_modules", ".env", ".secrets", "secrets", "credentials",
  "certificates", "private", "coverage", "dist", "build", ".next"
]);

function cleanRelativePath(value) {
  const raw = String(value ?? "").replace(/\\/g, "/");
  if (!raw || raw.includes("\0") || raw.startsWith("/") || /^[a-zA-Z]:/.test(raw)) {
    throw Object.assign(new Error("Repository path is invalid."), { code: "SF_PATH_INVALID" });
  }
  const parts = raw.split("/");
  if (parts.some(part => !part || part === "." || part === ".." || part.startsWith("."))) {
    throw Object.assign(new Error("Repository path contains a forbidden segment."), { code: "SF_PATH_FORBIDDEN" });
  }
  if (!(ALLOWED_ROOTS.includes(parts[0]) || (parts.length === 1 && ALLOWED_ROOT_FILES.has(parts[0])))) {
    throw Object.assign(new Error("Repository path is outside the approved source roots."), { code: "SF_PATH_OUTSIDE_ROOT" });
  }
  if (parts.some(part => DENIED_PARTS.has(part.toLowerCase()) || /^(\.env|id_rsa|.*\.(pem|key|p12|pfx))$/i.test(part))) {
    throw Object.assign(new Error("Repository path is restricted."), { code: "SF_PATH_RESTRICTED" });
  }
  return parts.join("/");
}

function cleanCandidatePath(value) {
  const raw = String(value ?? "").replace(/\\/g, "/");
  if (!raw || raw.includes("\0") || raw.startsWith("/") || /^[a-zA-Z]:/.test(raw)) {
    throw Object.assign(new Error("Candidate path is invalid."), { code: "SF_CANDIDATE_PATH_INVALID" });
  }
  const parts = raw.split("/");
  if (parts.some(part => !part || part === "." || part === ".." || part.startsWith("."))) {
    throw Object.assign(new Error("Candidate path contains a forbidden segment."), { code: "SF_CANDIDATE_PATH_FORBIDDEN" });
  }
  if (parts.some(part => DENIED_PARTS.has(part.toLowerCase()) || /^(\.env|id_rsa|.*\.(pem|key|p12|pfx))$/i.test(part))) {
    throw Object.assign(new Error("Candidate path is restricted."), { code: "SF_CANDIDATE_PATH_RESTRICTED" });
  }
  return parts.join("/");
}

function within(root, target) {
  const relative = path.relative(root, target);
  return relative !== "" && !relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative);
}

function digest(content) {
  return crypto.createHash("sha256").update(content).digest("hex");
}

function termsFor(value) {
  return [...new Set(String(value ?? "").toLowerCase().match(/[a-z0-9_/-]{3,}/g) || [])].slice(0, 40);
}

function createSoftwareFactoryRepositoryAdapter({
  repositoryRoot = path.resolve(__dirname, "../.."),
  candidateRoot = path.join(os.tmpdir(), "nkwasibwe-irhcf-software-factory-candidates"),
  limits = {}
} = {}) {
  const caps = { ...DEFAULTS, ...limits };
  const root = path.resolve(repositoryRoot);
  const stagingRoot = path.resolve(candidateRoot);

  function resolveReadPath(relativePath) {
    const safe = cleanRelativePath(relativePath);
    const target = path.resolve(root, safe);
    if (!within(root, target)) {
      throw Object.assign(new Error("Repository path escaped its root."), { code: "SF_PATH_ESCAPE" });
    }
    return { safe, target };
  }

  async function listFiles() {
    const files = [];
    let visitedBytes = 0;
    async function walk(directory, prefix, depth) {
      if (depth > 8 || files.length >= caps.maxFiles || visitedBytes >= caps.maxScanBytes) return;
      let entries;
      try { entries = await fs.readdir(directory, { withFileTypes: true }); }
      catch (error) {
        if (error.code === "ENOENT" || error.code === "EACCES") return;
        throw error;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (files.length >= caps.maxFiles || visitedBytes >= caps.maxScanBytes) break;
        if (entry.name.startsWith(".") || DENIED_PARTS.has(entry.name.toLowerCase())) continue;
        const relative = prefix ? prefix + "/" + entry.name : entry.name;
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          await walk(path.join(directory, entry.name), relative, depth + 1);
        } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
          let stat;
          try { stat = await fs.stat(path.join(directory, entry.name)); } catch { continue; }
          if (stat.size > caps.maxFileBytes) continue;
          visitedBytes += stat.size;
          files.push({ path: relative, size: stat.size });
        }
      }
    }
    for (const top of ALLOWED_ROOTS) {
      await walk(path.join(root, top), top, 0);
    }
    for (const name of [...ALLOWED_ROOT_FILES].sort()) {
      try {
        const stat = await fs.stat(path.join(root, name));
        if (stat.isFile() && stat.size <= caps.maxFileBytes) files.push({ path: name, size: stat.size });
      } catch {}
    }
    return files.slice(0, caps.maxFiles);
  }

  async function readFile(relativePath) {
    const { safe, target } = resolveReadPath(relativePath);
    const parent = await fs.realpath(path.dirname(target));
    const canonicalRoot = await fs.realpath(root);
    if (parent !== canonicalRoot && !within(canonicalRoot, parent)) {
      throw Object.assign(new Error("Repository path resolves outside its root."), { code: "SF_PATH_ESCAPE" });
    }
    const stat = await fs.lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > caps.maxFileBytes) {
      throw Object.assign(new Error("Only bounded regular source files may be read."), { code: "SF_FILE_NOT_READABLE" });
    }
    const content = await fs.readFile(target, "utf8");
    return { path: safe, content, size: Buffer.byteLength(content), sha256: digest(content) };
  }

  async function searchText(query, { maxResults = 20 } = {}) {
    const terms = termsFor(query);
    if (!terms.length) return [];
    const files = await listFiles();
    const results = [];
    let scanned = 0;
    for (const item of files) {
      if (scanned >= caps.maxScanBytes || results.length >= Math.max(1, Math.min(50, maxResults))) break;
      let file;
      try { file = await readFile(item.path); } catch { continue; }
      scanned += file.size;
      const lower = file.content.toLowerCase();
      const hits = terms.filter(term => lower.includes(term));
      if (hits.length) {
        const first = lower.indexOf(hits[0]);
        const start = Math.max(0, first - 240);
        results.push({
          path: item.path,
          sha256: file.sha256,
          matchedTerms: hits,
          excerpt: file.content.slice(start, start + 900)
        });
      }
    }
    return results;
  }

  async function getContext({ task = "" } = {}) {
    const files = await listFiles();
    const terms = termsFor(task);
    const ranked = [];
    let scanned = 0;
    for (const item of files) {
      if (scanned >= caps.maxScanBytes) break;
      let file;
      try { file = await readFile(item.path); } catch { continue; }
      scanned += file.size;
      const lowerPath = item.path.toLowerCase();
      const lowerContent = file.content.toLowerCase();
      const pathScore = terms.reduce((sum, term) => sum + (lowerPath.includes(term) ? 8 : 0), 0);
      const contentScore = terms.reduce((sum, term) => {
        const first = lowerContent.indexOf(term);
        return sum + (first < 0 ? 0 : 1 + Math.min(3, lowerContent.split(term).length - 2));
      }, 0);
      ranked.push({ item, file, score: pathScore + contentScore });
    }
    ranked.sort((a, b) => b.score - a.score || a.item.path.localeCompare(b.item.path));
    const excerpts = [];
    let used = 0;
    for (const entry of ranked.slice(0, caps.maxContextFiles)) {
      const content = entry.file.content.slice(0, Math.max(0, caps.maxContextBytes - used));
      if (!content) break;
      excerpts.push({ path: entry.file.path, sha256: entry.file.sha256, content });
      used += Buffer.byteLength(content);
      if (used >= caps.maxContextBytes) break;
    }
    const inspectedByPath = new Map(ranked.map(entry => [entry.item.path, entry.file]));
    return {
      repositoryRootLabel: "assigned IRHCF repository (read-only view)",
      inventory: files.map(item => {
        const inspected = inspectedByPath.get(item.path);
        return {
          path: item.path,
          size: item.size,
          sha256: inspected?.sha256 || null,
          inspected: Boolean(inspected)
        };
      }),
      excerpts,
      scannedBytes: scanned,
      limits: { maxFiles: caps.maxFiles, maxScanBytes: caps.maxScanBytes, maxContextFiles: caps.maxContextFiles, maxContextBytes: caps.maxContextBytes }
    };
  }

  async function stageCandidateFiles({ taskId, files } = {}) {
    if (!Array.isArray(files) || files.length === 0 || files.length > caps.maxCandidateFiles) {
      throw Object.assign(new Error("Candidate file manifest is empty or exceeds its file limit."), { code: "SF_CANDIDATE_MANIFEST_INVALID" });
    }
    const safeTask = String(taskId || "task").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80) || "task";
    const workspaceId = safeTask + "_" + crypto.randomUUID();
    const workspace = path.join(stagingRoot, workspaceId);
    await fs.mkdir(workspace, { recursive: true, mode: 0o700 });
    let total = 0;
    const written = [];
    try {
      for (const item of files) {
        const relative = cleanCandidatePath(item?.path);
        const content = String(item?.content ?? "");
        const bytes = Buffer.byteLength(content);
        if (bytes > caps.maxCandidateFileBytes) throw new Error("Candidate file exceeds per-file size limit: " + relative);
        total += bytes;
        if (total > caps.maxCandidateBytes) throw new Error("Candidate project exceeds total size limit.");
        const target = path.resolve(workspace, relative);
        if (!within(workspace, target)) throw new Error("Candidate path escaped its isolated workspace.");
        await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        const temp = target + "." + crypto.randomUUID() + ".tmp";
        await fs.writeFile(temp, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
        await fs.rename(temp, target);
        written.push({ path: relative, size: bytes, sha256: digest(content) });
      }
      return { workspaceId, workspacePath: workspace, isolated: true, productionRepositoryModified: false, files: written, totalBytes: total };
    } catch (error) {
      await fs.rm(workspace, { recursive: true, force: true });
      throw error;
    }
  }


  async function stageCandidatePatch({ taskId, baseFiles, changes } = {}) {
    if (!Array.isArray(baseFiles) || !Array.isArray(changes) || changes.length === 0 ||
        baseFiles.length > caps.maxFiles || changes.length > caps.maxCandidateFiles) {
      throw Object.assign(new Error("Candidate patch manifest is invalid or exceeds limits."), { code: "SF_PATCH_MANIFEST_INVALID" });
    }
    const base = new Map();
    let baseBytes = 0;
    for (const item of baseFiles) {
      const relative = cleanRelativePath(item?.path);
      if (base.has(relative)) throw new Error("Duplicate base file: " + relative);
      const current = await readFile(relative);
      if (!item.sha256 || current.sha256 !== item.sha256) {
        throw Object.assign(new Error("Base file changed after inspection: " + relative), { code: "SF_PATCH_STALE_BASE" });
      }
      baseBytes += current.size;
      if (baseBytes > caps.maxCandidateBytes) {
        throw Object.assign(new Error("Candidate base snapshot exceeds total size limit."), { code: "SF_PATCH_BASE_TOO_LARGE" });
      }
      base.set(relative, current);
    }
    const changed = new Map();
    let total = baseBytes;
    for (const item of changes) {
      const relative = cleanCandidatePath(item?.path);
      if (changed.has(relative)) throw new Error("Duplicate candidate change: " + relative);
      const content = String(item?.content ?? "");
      const bytes = Buffer.byteLength(content);
      if (bytes > caps.maxCandidateFileBytes) throw new Error("Candidate file exceeds per-file limit: " + relative);
      total += bytes;
      if (total > caps.maxCandidateBytes) throw new Error("Candidate patch exceeds total size limit.");
      const prior = base.get(relative);
      if (prior) {
        if (item.expectedSha256 !== prior.sha256) {
          throw Object.assign(new Error("Expected file fingerprint does not match inspected base: " + relative), { code: "SF_PATCH_HASH_MISMATCH" });
        }
      } else {
        if (item.expectedSha256 !== null) {
          throw Object.assign(new Error("New candidate files must explicitly declare expectedSha256: null."), { code: "SF_PATCH_NEW_FILE_EXPECTATION_REQUIRED" });
        }
        try {
          await readFile(relative);
          throw Object.assign(new Error("Cannot add a file that already exists in the repository: " + relative), { code: "SF_PATCH_FILE_EXISTS" });
        } catch (error) {
          if (error.code === "SF_PATCH_FILE_EXISTS") throw error;
          if (!["ENOENT", "SF_PATH_OUTSIDE_ROOT", "SF_PATH_INVALID"].includes(error.code)) throw error;
        }
      }
      changed.set(relative, { content, sha256: digest(content), size: bytes });
    }
    const finalFileCount = base.size + [...changed.keys()].filter(relative => !base.has(relative)).length;
    if (finalFileCount > caps.maxCandidateFiles) {
      throw Object.assign(new Error("Candidate project exceeds the maximum final file count."), { code: "SF_CANDIDATE_FILE_LIMIT" });
    }

    const safeTask = String(taskId || "task").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80) || "task";
    const workspaceId = safeTask + "_" + crypto.randomUUID();
    const workspace = path.join(stagingRoot, workspaceId);
    await fs.mkdir(workspace, { recursive: true, mode: 0o700 });
    const written = [];
    try {
      for (const [relative, file] of base) {
        const target = path.resolve(workspace, relative);
        if (!within(workspace, target)) throw new Error("Base path escaped candidate workspace.");
        await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        await fs.writeFile(target, file.content, { encoding: "utf8", flag: "wx", mode: 0o600 });
        written.push({ path: relative, role: "base", sha256: file.sha256, size: file.size });
      }
      for (const [relative, file] of changed) {
        const target = path.resolve(workspace, relative);
        if (!within(workspace, target)) throw new Error("Change path escaped candidate workspace.");
        await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        const temp = target + "." + crypto.randomUUID() + ".tmp";
        await fs.writeFile(temp, file.content, { encoding: "utf8", flag: "wx", mode: 0o600 });
        await fs.rename(temp, target);
        written.push({ path: relative, role: "change", sha256: file.sha256, size: file.size });
      }
      const finalFiles = new Map();
      for (const file of written) finalFiles.set(file.path, file);
      const manifest = [...finalFiles.values()];
      return {
        workspaceId, workspacePath: workspace, isolated: true,
        productionRepositoryModified: false, baseFileCount: base.size,
        changedFileCount: changed.size, files: manifest,
        totalBytes: manifest.reduce((sum, file) => sum + file.size, 0)
      };
    } catch (error) {
      await fs.rm(workspace, { recursive: true, force: true });
      throw error;
    }
  }

  async function readCandidateFiles(workspaceId, manifest = []) {
    const safe = String(workspaceId || "");
    if (!/^[A-Za-z0-9_-]{1,80}_[0-9a-f-]{36}$/i.test(safe)) {
      throw Object.assign(new Error("Candidate workspace identifier is invalid."), { code: "SF_CANDIDATE_ID_INVALID" });
    }
    if (!Array.isArray(manifest) || manifest.length < 1 || manifest.length > caps.maxCandidateFiles) {
      throw Object.assign(new Error("Candidate file manifest is empty or exceeds its read limit."), { code: "SF_CANDIDATE_MANIFEST_INVALID" });
    }
    const workspace = path.resolve(stagingRoot, safe);
    if (!within(stagingRoot, workspace)) {
      throw Object.assign(new Error("Candidate workspace escaped its staging root."), { code: "SF_CANDIDATE_PATH_ESCAPE" });
    }
    const canonicalRoot = await fs.realpath(stagingRoot);
    const canonicalWorkspace = await fs.realpath(workspace);
    if (!within(canonicalRoot, canonicalWorkspace)) {
      throw Object.assign(new Error("Candidate workspace resolves outside its staging root."), { code: "SF_CANDIDATE_PATH_ESCAPE" });
    }
    const seen = new Set();
    let total = 0;
    const files = [];
    for (const item of manifest) {
      const relative = cleanCandidatePath(item?.path);
      if (seen.has(relative)) throw Object.assign(new Error("Duplicate candidate read path."), { code: "SF_CANDIDATE_DUPLICATE_PATH" });
      seen.add(relative);
      const target = path.resolve(canonicalWorkspace, relative);
      if (!within(canonicalWorkspace, target)) {
        throw Object.assign(new Error("Candidate file escaped its workspace."), { code: "SF_CANDIDATE_PATH_ESCAPE" });
      }
      const parent = await fs.realpath(path.dirname(target));
      if (parent !== canonicalWorkspace && !within(canonicalWorkspace, parent)) {
        throw Object.assign(new Error("Candidate file parent resolves outside its workspace."), { code: "SF_CANDIDATE_PATH_ESCAPE" });
      }
      const stat = await fs.lstat(target);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > caps.maxCandidateFileBytes) {
        throw Object.assign(new Error("Candidate file is not a bounded regular file."), { code: "SF_CANDIDATE_FILE_NOT_READABLE" });
      }
      const content = await fs.readFile(target, "utf8");
      const bytes = Buffer.byteLength(content, "utf8");
      total += bytes;
      if (total > caps.maxCandidateBytes) {
        throw Object.assign(new Error("Candidate source exceeds total read size limit."), { code: "SF_CANDIDATE_TOO_LARGE" });
      }
      files.push({ name: relative, content, bytes, sha256: digest(content) });
    }
    return files;
  }

  async function discardCandidate(workspaceId) {
    const safe = String(workspaceId || "");
    if (!/^[A-Za-z0-9_-]{1,80}_[0-9a-f-]{36}$/i.test(safe)) {
      throw Object.assign(new Error("Candidate workspace identifier is invalid."), { code: "SF_CANDIDATE_ID_INVALID" });
    }
    const target = path.resolve(stagingRoot, safe);
    if (!within(stagingRoot, target)) {
      throw Object.assign(new Error("Candidate workspace escaped its staging root."), { code: "SF_CANDIDATE_PATH_ESCAPE" });
    }
    await fs.rm(target, { recursive: true, force: true });
    return true;
  }

  return Object.freeze({ listFiles, readFile, searchText, getContext, stageCandidateFiles, stageCandidatePatch, readCandidateFiles, discardCandidate });
}

module.exports = {
  DEFAULTS,
  ALLOWED_ROOTS,
  cleanRelativePath,
  cleanCandidatePath,
  createSoftwareFactoryRepositoryAdapter
};
