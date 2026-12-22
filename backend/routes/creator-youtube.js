"use strict";

const express = require("express");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { createWriteStream } = require("node:fs");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { uploadVideo, YOUTUBE_UPLOAD_SCOPE } = require("../integrations/youtube-api-uploader");
const { getActiveAccount, getGoogleCredentials } = require("../integrations/connected-account-service");

const MAX_VIDEO_BYTES = 512 * 1024 * 1024;
const VIDEO_ID_PATTERN = /^video_[A-Za-z0-9_-]{3,200}$/;
const PRIVACY_STATUSES = new Set(["private", "unlisted", "public"]);

function boundedText(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function createCreatorYoutubeRouter({
  pool,
  authenticateToken,
  fetchImpl = globalThis.fetch,
  uploadImpl = uploadVideo,
  getActiveAccountImpl = getActiveAccount,
  getGoogleCredentialsImpl = getGoogleCredentials,
  videoProviderApiKey = process.env.OPENAI_API_KEY || ""
} = {}) {
  if (!pool?.query || typeof authenticateToken !== "function") {
    throw new Error("Creator YouTube publishing requires a database pool and authentication middleware.");
  }
  if (typeof fetchImpl !== "function" || typeof uploadImpl !== "function") {
    throw new Error("Creator YouTube publishing providers are unavailable.");
  }

  const router = express.Router();
  let schemaPromise;

  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = pool.query(`
        CREATE TABLE IF NOT EXISTS hand_of_god_venture_uploads (
          id BIGSERIAL PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          venture_id BIGINT NOT NULL REFERENCES hand_of_god_ventures(id) ON DELETE CASCADE,
          source_video_id TEXT NOT NULL,
          youtube_video_id TEXT,
          title TEXT NOT NULL,
          privacy_status TEXT NOT NULL,
          status TEXT NOT NULL,
          approval JSONB NOT NULL,
          error_code TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (user_id, source_video_id)
        )
      `).catch(error => {
        schemaPromise = null;
        throw error;
      });
    }
    return schemaPromise;
  }

  router.use(authenticateToken, async (_req, res, next) => {
    try {
      await ensureSchema();
      next();
    } catch (error) {
      console.error("[HAND_OF_GOD_YOUTUBE] Storage unavailable:", String(error?.message || error).slice(0, 200));
      res.status(503).json({ success: false, code: "CREATOR_UPLOAD_STORAGE_UNAVAILABLE", error: "Creator upload storage is temporarily unavailable." });
    }
  });

  router.get("/youtube/videos", async (req, res) => {
    const limit = Math.min(50, Math.max(1, Math.trunc(Number(req.query.limit) || 20)));
    try {
      const result = await pool.query(
        `SELECT provider_id,prompt,status,created_at,updated_at
         FROM media_jobs
         WHERE user_id=$1 AND media_type='video' AND status='completed'
           AND NOT EXISTS (
             SELECT 1 FROM hand_of_god_venture_uploads u
             WHERE u.user_id=$1 AND u.source_video_id=media_jobs.provider_id
               AND u.status IN ('uploading','completed')
           )
         ORDER BY updated_at DESC LIMIT $2`,
        [req.user.id, limit]
      );
      return res.json({ success: true, videos: result.rows });
    } catch (error) {
      console.error("[HAND_OF_GOD_YOUTUBE] Completed videos lookup failed:", String(error?.message || error).slice(0, 200));
      return res.status(500).json({ success: false, code: "CREATOR_VIDEO_LIST_FAILED", error: "Could not load completed videos." });
    }
  });

  router.post("/youtube/ventures/:ventureId/upload", async (req, res) => {
    const userId = req.user?.id;
    const ventureId = Number(req.params.ventureId);
    const sourceVideoId = boundedText(req.body?.sourceVideoId, 220);
    const title = boundedText(req.body?.title, 100);
    const description = boundedText(req.body?.description, 5000);
    const tags = Array.isArray(req.body?.tags) ? req.body.tags.slice(0, 30).map(tag => boundedText(tag, 100)).filter(Boolean) : [];
    const privacyStatus = boundedText(req.body?.privacyStatus, 20).toLowerCase() || "private";

    if (!Number.isSafeInteger(ventureId) || ventureId < 1 || !VIDEO_ID_PATTERN.test(sourceVideoId) || !title) {
      return res.status(400).json({ success: false, code: "CREATOR_UPLOAD_INPUT_INVALID", error: "Choose a valid creator venture, completed video and title." });
    }
    if (!PRIVACY_STATUSES.has(privacyStatus)) {
      return res.status(400).json({ success: false, code: "CREATOR_UPLOAD_PRIVACY_INVALID", error: "Choose private, unlisted or public visibility." });
    }
    if (typeof req.body?.containsSyntheticMedia !== "boolean" || typeof req.body?.selfDeclaredMadeForKids !== "boolean") {
      return res.status(400).json({ success: false, code: "CREATOR_UPLOAD_DISCLOSURE_REQUIRED", error: "Choose the altered/synthetic media disclosure and audience declaration for this video." });
    }
    const approval = {
      userApproved: req.body?.userApproved === true,
      rightsConfirmed: req.body?.rightsConfirmed === true,
      qualityConfirmed: req.body?.qualityConfirmed === true,
      containsSyntheticMedia: req.body.containsSyntheticMedia,
      selfDeclaredMadeForKids: req.body.selfDeclaredMadeForKids,
      approvedAt: new Date().toISOString(),
      privacyStatus
    };
    if (!approval.userApproved || !approval.rightsConfirmed || !approval.qualityConfirmed) {
      return res.status(400).json({
        success: false,
        code: "CREATOR_UPLOAD_APPROVAL_REQUIRED",
        error: "Confirm this exact upload, confirm you have rights to every asset, and confirm the video has passed your quality review."
      });
    }

    let uploadRecordId = null;
    let tempDir = null;
    req.setTimeout?.(300000);
    res.setTimeout?.(300000);
    try {
      const venture = await pool.query(
        "SELECT id,platform FROM hand_of_god_ventures WHERE id=$1 AND user_id=$2",
        [ventureId, userId]
      );
      if (!venture.rows[0] || venture.rows[0].platform !== "youtube") {
        return res.status(404).json({ success: false, code: "CREATOR_VENTURE_NOT_FOUND", error: "YouTube creator venture not found." });
      }

      const media = await pool.query(
        "SELECT provider_id,status FROM media_jobs WHERE user_id=$1 AND provider_id=$2 AND media_type='video'",
        [userId, sourceVideoId]
      );
      if (!media.rows[0]) {
        return res.status(404).json({ success: false, code: "CREATOR_SOURCE_VIDEO_NOT_FOUND", error: "This generated video does not belong to your account." });
      }
      if (media.rows[0].status !== "completed") {
        return res.status(409).json({ success: false, code: "CREATOR_SOURCE_VIDEO_NOT_READY", error: "Wait until the video generation job is completed." });
      }

      const account = await getActiveAccountImpl(pool, userId, "youtube");
      if (!account) {
        return res.status(409).json({ success: false, code: "YOUTUBE_ACCOUNT_NOT_CONNECTED", error: "Connect your YouTube channel before uploading." });
      }
      const scopes = Array.isArray(account.scopes) ? account.scopes : [];
      if (!scopes.includes(YOUTUBE_UPLOAD_SCOPE)) {
        return res.status(403).json({ success: false, code: "YOUTUBE_UPLOAD_SCOPE_MISSING", error: "Reconnect YouTube and approve the video upload permission." });
      }
      const credentials = await getGoogleCredentialsImpl(pool, account);
      if (!credentials?.access_token) {
        return res.status(409).json({ success: false, code: "YOUTUBE_REAUTH_REQUIRED", error: "Reconnect your YouTube account before uploading." });
      }

      const inserted = await pool.query(
        `INSERT INTO hand_of_god_venture_uploads
          (user_id,venture_id,source_video_id,title,privacy_status,status,approval)
         VALUES ($1,$2,$3,$4,$5,'uploading',$6::jsonb)
         ON CONFLICT (user_id,source_video_id) DO NOTHING
         RETURNING id`,
        [userId, ventureId, sourceVideoId, title, privacyStatus, JSON.stringify(approval)]
      );
      if (!inserted.rows[0]) {
        const existing = await pool.query(
          "SELECT id,status,youtube_video_id FROM hand_of_god_venture_uploads WHERE user_id=$1 AND source_video_id=$2",
          [userId, sourceVideoId]
        );
        return res.status(409).json({
          success: false,
          code: "CREATOR_SOURCE_VIDEO_ALREADY_SUBMITTED",
          error: "This source video already has an upload record. Use the existing result instead of creating a duplicate.",
          upload: existing.rows[0] || null
        });
      }
      uploadRecordId = inserted.rows[0].id;

      if (!videoProviderApiKey) {
        const error = new Error("The video provider API key is not configured on the server.");
        error.code = "MEDIA_PROVIDER_UNAVAILABLE";
        throw error;
      }
      const upstream = await fetchImpl(
        "https://api.openai.com/v1/videos/" + encodeURIComponent(sourceVideoId) + "/content",
        { headers: { Authorization: "Bearer " + videoProviderApiKey }, signal: AbortSignal.timeout(300000) }
      );
      if (!upstream.ok || !upstream.body) {
        const error = new Error("The completed source video could not be downloaded from its provider.");
        error.code = "CREATOR_SOURCE_DOWNLOAD_FAILED";
        throw error;
      }
      const contentLength = Number(upstream.headers?.get?.("content-length") || 0);
      if (contentLength > MAX_VIDEO_BYTES) {
        const error = new Error("The source video exceeds the 512 MB upload limit.");
        error.code = "CREATOR_SOURCE_VIDEO_TOO_LARGE";
        throw error;
      }

      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-creator-upload-"));
      const filePath = path.join(tempDir, "creator-video.mp4");
      let bytesWritten = 0;
      const sizeGuard = new Transform({
        transform(chunk, _encoding, callback) {
          bytesWritten += chunk.length;
          if (bytesWritten > MAX_VIDEO_BYTES) {
            const error = new Error("The source video exceeds the 512 MB upload limit.");
            error.code = "CREATOR_SOURCE_VIDEO_TOO_LARGE";
            callback(error);
            return;
          }
          callback(null, chunk);
        }
      });
      await pipeline(Readable.fromWeb(upstream.body), sizeGuard, createWriteStream(filePath, { flags: "wx" }));
      if (!bytesWritten) throw new Error("The source video file was empty.");

      const published = await uploadImpl({
        accessToken: credentials.access_token,
        filePath,
        title,
        description,
        tags,
        privacyStatus,
        containsSyntheticMedia: approval.containsSyntheticMedia,
        selfDeclaredMadeForKids: approval.selfDeclaredMadeForKids
      });
      const youtubeVideoId = boundedText(published?.video?.id, 160);
      if (!youtubeVideoId) {
        const error = new Error("YouTube did not return a video ID; upload status could not be verified.");
        error.code = "YOUTUBE_UPLOAD_UNVERIFIED";
        throw error;
      }

      await pool.query(
        `UPDATE hand_of_god_venture_uploads
         SET youtube_video_id=$1,status='completed',updated_at=CURRENT_TIMESTAMP
         WHERE id=$2 AND user_id=$3`,
        [youtubeVideoId, uploadRecordId, userId]
      );
      return res.status(201).json({
        success: true,
        upload: {
          id: uploadRecordId,
          sourceVideoId,
          youtubeVideoId,
          title,
          privacyStatus,
          status: "completed",
          url: "https://www.youtube.com/watch?v=" + encodeURIComponent(youtubeVideoId)
        }
      });
    } catch (error) {
      const code = String(error?.code || "CREATOR_YOUTUBE_UPLOAD_FAILED");
      if (uploadRecordId !== null) {
        await pool.query(
          `UPDATE hand_of_god_venture_uploads
           SET status='failed',error_code=$1,updated_at=CURRENT_TIMESTAMP
           WHERE id=$2 AND user_id=$3`,
          [code, uploadRecordId, userId]
        ).catch(() => {});
      }
      console.error("[HAND_OF_GOD_YOUTUBE] Upload failed:", { code, message: String(error?.message || error).slice(0, 240) });
      const status = code === "CREATOR_SOURCE_VIDEO_TOO_LARGE" ? 413 :
        code === "GOOGLE_OAUTH_REFRESH_FAILED" ? 409 :
        code === "YOUTUBE_UPLOAD_FAILED" || code === "YOUTUBE_UPLOAD_INIT_FAILED" || code === "CREATOR_SOURCE_DOWNLOAD_FAILED" ? 502 :
        code === "MEDIA_PROVIDER_UNAVAILABLE" ? 503 : 500;
      return res.status(status).json({
        success: false,
        code,
        error: String(error?.message || "YouTube upload failed.").slice(0, 300)
      });
    } finally {
      if (tempDir) await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  return router;
}

module.exports = { createCreatorYoutubeRouter, MAX_VIDEO_BYTES, boundedText };
