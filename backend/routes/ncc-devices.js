"use strict";

const express = require("express");
const crypto = require("node:crypto");

function createNccDeviceRouter({ pool, authenticateToken, maxDevices = 10 } = {}) {
  if (!pool || typeof pool.query !== "function" || typeof authenticateToken !== "function") {
    throw new Error("NCC device routes require a database pool and authentication middleware.");
  }
  const router = express.Router();
  let schemaPromise = null;

  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = pool.query(`
        CREATE TABLE IF NOT EXISTS ncc_devices (
          id UUID PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          device_label TEXT NOT NULL,
          platform TEXT NOT NULL CHECK (platform IN ('android','ios','web','other')),
          public_key TEXT,
          device_secret_hash CHAR(64) NOT NULL,
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
          last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          revoked_at TIMESTAMPTZ,
          UNIQUE (user_id, id)
        );
        CREATE INDEX IF NOT EXISTS idx_ncc_devices_user_status
          ON ncc_devices(user_id, status, last_seen_at DESC);
      `).catch(error => { schemaPromise = null; throw error; });
    }
    return schemaPromise;
  }

  router.post("/devices", authenticateToken, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      await ensureSchema();
      const label = typeof req.body?.deviceLabel === "string" ? req.body.deviceLabel.trim().slice(0, 80) : "";
      const platform = String(req.body?.platform || "").toLowerCase();
      const publicKey = typeof req.body?.publicKey === "string" ? req.body.publicKey.trim() : null;
      if (!label || !["android", "ios", "web", "other"].includes(platform)) {
        return res.status(400).json({ success:false, code:"NCC_DEVICE_INPUT_INVALID", error:"A device label and supported platform are required." });
      }
      if (publicKey && (publicKey.length > 4096 || !/^[A-Za-z0-9+/=_-]+$/.test(publicKey))) {
        return res.status(400).json({ success:false, code:"NCC_DEVICE_KEY_INVALID", error:"The public key format is invalid." });
      }
      const count = await pool.query("SELECT COUNT(*)::int AS total FROM ncc_devices WHERE user_id=$1 AND status='active'", [Number(req.user.id)]);
      if (Number(count.rows?.[0]?.total || 0) >= maxDevices) {
        return res.status(409).json({ success:false, code:"NCC_DEVICE_LIMIT_REACHED", error:"The active device limit has been reached. Revoke an old device first." });
      }
      const id = crypto.randomUUID();
      const deviceSecret = crypto.randomBytes(32).toString("base64url");
      const secretHash = crypto.createHash("sha256").update(deviceSecret).digest("hex");
      await pool.query(
        "INSERT INTO ncc_devices (id,user_id,device_label,platform,public_key,device_secret_hash) VALUES ($1,$2,$3,$4,$5,$6)",
        [id, Number(req.user.id), label, platform, publicKey, secretHash]
      );
      return res.status(201).json({ success:true, device:{ id, deviceLabel:label, platform, status:"active" }, deviceSecret, secretNotice:"Store this secret in Android Keystore or the platform secure credential store. It is returned only at registration and is not recoverable." });
    } catch {
      return res.status(503).json({ success:false, code:"NCC_DEVICE_SERVICE_UNAVAILABLE", error:"NCC device registration is temporarily unavailable." });
    }
  });

  router.get("/devices", authenticateToken, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      await ensureSchema();
      const result = await pool.query(
        "SELECT id,device_label,platform,status,last_seen_at,created_at,revoked_at FROM ncc_devices WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50",
        [Number(req.user.id)]
      );
      return res.json({ success:true, devices:result.rows || [] });
    } catch {
      return res.status(503).json({ success:false, code:"NCC_DEVICE_SERVICE_UNAVAILABLE", error:"NCC device list is temporarily unavailable." });
    }
  });

  router.delete("/devices/:deviceId", authenticateToken, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      await ensureSchema();
      const deviceId = String(req.params?.deviceId || "");
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deviceId)) {
        return res.status(400).json({ success:false, code:"NCC_DEVICE_ID_INVALID", error:"Device ID is invalid." });
      }
      const result = await pool.query(
        "UPDATE ncc_devices SET status='revoked',revoked_at=NOW(),device_secret_hash=repeat('0',64) WHERE id=$1 AND user_id=$2 AND status='active' RETURNING id",
        [deviceId, Number(req.user.id)]
      );
      if (!result.rows?.length) {
        return res.status(404).json({ success:false, code:"NCC_DEVICE_NOT_FOUND", error:"Active device was not found." });
      }
      return res.json({ success:true, revokedDeviceId:deviceId, message:"Device access revoked." });
    } catch {
      return res.status(503).json({ success:false, code:"NCC_DEVICE_SERVICE_UNAVAILABLE", error:"NCC device revocation is temporarily unavailable." });
    }
  });

  return router;
}

module.exports = { createNccDeviceRouter };
