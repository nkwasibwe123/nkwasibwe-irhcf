"use strict";

const express = require("express");

const SAFE_NAME = /^[^\u0000-\u001f\u007f]{1,180}$/;
const SAFE_CONTENT_TYPE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;

function statusForStorageError(error) {
  const code = String(error?.code || "");
  if (code === "N_STORAGE_FILE_TOO_LARGE" || code === "N_STORAGE_QUOTA_EXCEEDED" ||
      code === "N_STORAGE_FILE_QUOTA") return 413;
  if (code === "N_STORAGE_ID_INVALID" || code === "N_STORAGE_DATA_INVALID" ||
      code === "N_STORAGE_USER_INVALID" || code === "N_STORAGE_NAME_INVALID") return 400;
  if (code === "N_STORAGE_ROOT_REQUIRED" || code === "N_STORAGE_KEY_INVALID" ||
      code === "N_STORAGE_KEY_PROVIDER_REQUIRED") return 503;
  return 500;
}

function createNativeStorageRouter({
  storage,
  authenticateToken,
  checkRateLimit,
  maxRequestBytes = 10 * 1024 * 1024 + 256
} = {}) {
  if (!storage || !["put", "get", "list", "remove", "usage"].every(name => typeof storage[name] === "function")) {
    throw new Error("Native storage router requires an initialized storage adapter.");
  }
  if (typeof authenticateToken !== "function") {
    throw new Error("Native storage router requires account authentication.");
  }
  const limit = Number(maxRequestBytes);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Invalid native storage request limit.");

  const router = express.Router();
  const rateLimited = (req, res, action, max) => {
    if (typeof checkRateLimit !== "function") return false;
    const result = checkRateLimit(req, action, max);
    if (result?.allowed === true) return false;
    res.setHeader("Retry-After", String(Math.max(1, Number(result?.retryAfter) || 60)));
    res.setHeader("Cache-Control", "no-store");
    res.status(429).json({ success: false, code: "N_STORAGE_RATE_LIMITED" });
    return true;
  };
  const ownerId = req => {
    const id = Number(req.user?.id);
    return Number.isSafeInteger(id) && id > 0 ? String(id) : null;
  };
  const handleError = (res, error, label) => {
    const status = statusForStorageError(error);
    if (status >= 500) console.error("[N_STORAGE] " + label + " failed:", String(error?.message || error).slice(0, 180));
    res.setHeader("Cache-Control", "no-store");
    return res.status(status).json({
      success: false,
      code: status === 500 ? "N_STORAGE_UNAVAILABLE" : (error.code || "N_STORAGE_ERROR")
    });
  };

  router.use(authenticateToken);

  router.get("/usage", async (req, res) => {
    if (rateLimited(req, res, "native-storage-usage", 60)) return;
    const userId = ownerId(req);
    if (!userId) return res.status(401).json({ success: false, code: "AUTH_REQUIRED" });
    try {
      const usage = await storage.usage(userId);
      return res.set("Cache-Control", "no-store").json({ success: true, usage });
    } catch (error) {
      return handleError(res, error, "usage");
    }
  });

  router.get("/objects", async (req, res) => {
    if (rateLimited(req, res, "native-storage-list", 60)) return;
    const userId = ownerId(req);
    if (!userId) return res.status(401).json({ success: false, code: "AUTH_REQUIRED" });
    try {
      const objects = await storage.list(userId);
      return res.set("Cache-Control", "no-store").json({ success: true, objects });
    } catch (error) {
      return handleError(res, error, "list");
    }
  });

  router.post("/objects", express.raw({ type: "application/octet-stream", limit }), async (req, res) => {
    if (rateLimited(req, res, "native-storage-upload", 20)) return;
    const userId = ownerId(req);
    if (!userId) return res.status(401).json({ success: false, code: "AUTH_REQUIRED" });
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ success: false, code: "N_STORAGE_DATA_INVALID" });
    }
    const rawName = String(req.get("x-file-name") || "file");
    if (!SAFE_NAME.test(rawName)) return res.status(400).json({ success: false, code: "N_STORAGE_NAME_INVALID" });
    try {
      const object = await storage.put(userId, {
        name: rawName,
        contentType: SAFE_CONTENT_TYPE.test(String(req.get("x-file-content-type") || ""))
          ? String(req.get("x-file-content-type")).toLowerCase()
          : "application/octet-stream",
        data: req.body
      });
      return res.status(201).set("Cache-Control", "no-store").json({ success: true, object });
    } catch (error) {
      return handleError(res, error, "upload");
    }
  });

  router.get("/objects/:id", async (req, res) => {
    if (rateLimited(req, res, "native-storage-download", 60)) return;
    const userId = ownerId(req);
    if (!userId) return res.status(401).json({ success: false, code: "AUTH_REQUIRED" });
    try {
      const result = await storage.get(userId, req.params.id);
      if (!result) return res.status(404).set("Cache-Control", "no-store").json({ success: false, code: "N_STORAGE_OBJECT_NOT_FOUND" });
      const name = String(result.metadata.name || "file").replace(/[\u0000-\u001f\u007f"\\/]/g, "_").slice(0, 180);
      const contentType = SAFE_CONTENT_TYPE.test(String(result.metadata.contentType || ""))
        ? String(result.metadata.contentType) : "application/octet-stream";
      res.set({
        "Cache-Control": "no-store",
        "Content-Type": contentType,
        "Content-Length": String(result.data.length),
        "Content-Disposition": `attachment; filename="${name}"`,
        "X-Content-Type-Options": "nosniff"
      });
      return res.status(200).send(result.data);
    } catch (error) {
      return handleError(res, error, "download");
    }
  });

  router.delete("/objects/:id", async (req, res) => {
    if (rateLimited(req, res, "native-storage-delete", 30)) return;
    const userId = ownerId(req);
    if (!userId) return res.status(401).json({ success: false, code: "AUTH_REQUIRED" });
    try {
      const deleted = await storage.remove(userId, req.params.id);
      if (!deleted) return res.status(404).set("Cache-Control", "no-store").json({ success: false, code: "N_STORAGE_OBJECT_NOT_FOUND" });
      return res.set("Cache-Control", "no-store").json({ success: true, deleted: true });
    } catch (error) {
      return handleError(res, error, "delete");
    }
  });

  return router;
}

module.exports = { createNativeStorageRouter, statusForStorageError };
