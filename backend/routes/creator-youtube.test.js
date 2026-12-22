"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createCreatorYoutubeRouter } = require("./creator-youtube");
const { YOUTUBE_UPLOAD_SCOPE } = require("../integrations/youtube-api-uploader");

async function withServer({
  ventureOwned = true,
  mediaOwned = true,
  accountScopes = [YOUTUBE_UPLOAD_SCOPE],
  existingUpload = null,
  completedVideos = [],
  fetchImpl,
  uploadImpl
} = {}, run) {
  const state = { queries: [], uploadRows: [], nextId: 1, updated: [] };
  const pool = {
    async query(sql, params = []) {
      state.queries.push({ sql, params });
      if (sql.includes("SELECT id,platform FROM hand_of_god_ventures")) {
        return { rows: ventureOwned ? [{ id: 5, platform: "youtube" }] : [] };
      }
      if (sql.includes("SELECT provider_id,prompt,status,created_at,updated_at")) {
        return { rows: completedVideos.filter(video => video.user_id === params[0]).slice(0, params[1]) };
      }
      if (sql.includes("SELECT provider_id,status FROM media_jobs")) {
        return { rows: mediaOwned ? [{ provider_id: "video_abc123", status: "completed" }] : [] };
      }
      if (sql.includes("INSERT INTO hand_of_god_venture_uploads")) {
        if (existingUpload) return { rows: [] };
        const row = { id: state.nextId++ };
        state.uploadRows.push(row);
        return { rows: [row] };
      }
      if (sql.includes("SELECT id,status,youtube_video_id FROM hand_of_god_venture_uploads")) {
        return { rows: existingUpload ? [existingUpload] : [] };
      }
      if (sql.includes("UPDATE hand_of_god_venture_uploads")) {
        state.updated.push({ sql, params });
        return { rows: [] };
      }
      return { rows: [] };
    }
  };
  const app = express();
  app.use(express.json());
  app.use("/api/hand-of-god", createCreatorYoutubeRouter({
    pool,
    authenticateToken(req, _res, next) { req.user = { id: 42 }; next(); },
    videoProviderApiKey: "test-video-provider-key",
    fetchImpl: fetchImpl || (async () => new Response(new Uint8Array([0, 0, 0, 1, 102, 116, 121, 112]), {
      status: 200,
      headers: { "content-type": "video/mp4", "content-length": "8" }
    })),
    uploadImpl: uploadImpl || (async () => ({ video: { id: "yt_video_123" } })),
    getActiveAccountImpl: async () => ({ id: 9, scopes: accountScopes }),
    getGoogleCredentialsImpl: async () => ({ access_token: "test-access-token" })
  }));
  const server = app.listen(0);
  await new Promise(resolve => server.once("listening", resolve));
  const baseUrl = "http://127.0.0.1:" + server.address().port;
  try {
    await run({ baseUrl, state });
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

function validBody(overrides = {}) {
  return {
    sourceVideoId: "video_abc123",
    title: "An original science story",
    description: "A short science explainer.",
    tags: ["science", "learning"],
    privacyStatus: "private",
    userApproved: true,
    rightsConfirmed: true,
    qualityConfirmed: true,
    containsSyntheticMedia: false,
    selfDeclaredMadeForKids: false,
    ...overrides
  };
}

test("YouTube upload requires per-video user, rights and quality approval", async () => {
  let uploadCalled = false;
  await withServer({ uploadImpl: async () => { uploadCalled = true; return { video: { id: "yt_1" } }; } }, async ({ baseUrl }) => {
    const response = await fetch(baseUrl + "/api/hand-of-god/youtube/ventures/5/upload", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validBody({ userApproved: false }))
    });
    const payload = await response.json();
    assert.equal(response.status, 400);
    assert.equal(payload.code, "CREATOR_UPLOAD_APPROVAL_REQUIRED");
    assert.equal(uploadCalled, false);
  });
});

test("YouTube upload downloads only the user's completed video and records verified upload result", async () => {
  let requestedUrl = "";
  let uploaded = null;
  await withServer({
    fetchImpl: async url => {
      requestedUrl = url;
      return new Response(new Uint8Array([0, 0, 0, 1, 102, 116, 121, 112]), {
        status: 200,
        headers: { "content-type": "video/mp4", "content-length": "8" }
      });
    },
    uploadImpl: async args => { uploaded = args; return { video: { id: "yt_video_123" } }; }
  }, async ({ baseUrl, state }) => {
    const response = await fetch(baseUrl + "/api/hand-of-god/youtube/ventures/5/upload", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validBody({ privacyStatus: "unlisted" }))
    });
    const payload = await response.json();
    assert.equal(response.status, 201);
    assert.equal(payload.upload.youtubeVideoId, "yt_video_123");
    assert.equal(payload.upload.privacyStatus, "unlisted");
    assert.match(payload.upload.url, /yt_video_123/);
    assert.match(requestedUrl, /\/v1\/videos\/video_abc123\/content$/);
    assert.equal(uploaded.accessToken, "test-access-token");
    assert.equal(uploaded.title, "An original science story");
    assert.equal(uploaded.containsSyntheticMedia, false);
    assert.equal(uploaded.selfDeclaredMadeForKids, false);
    assert.ok(state.queries.some(query => query.sql.includes("WHERE id=$1 AND user_id=$2") && query.params[1] === 42));
    assert.ok(state.updated.some(item => item.sql.includes("youtube_video_id=$1")));
  });
});

test("YouTube upload refuses videos not owned by the current user", async () => {
  let uploadCalled = false;
  await withServer({ mediaOwned: false, uploadImpl: async () => { uploadCalled = true; return { video: { id: "yt_1" } }; } }, async ({ baseUrl }) => {
    const response = await fetch(baseUrl + "/api/hand-of-god/youtube/ventures/5/upload", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validBody())
    });
    const payload = await response.json();
    assert.equal(response.status, 404);
    assert.equal(payload.code, "CREATOR_SOURCE_VIDEO_NOT_FOUND");
    assert.equal(uploadCalled, false);
  });
});

test("YouTube upload requires the upload OAuth scope", async () => {
  let uploadCalled = false;
  await withServer({ accountScopes: [], uploadImpl: async () => { uploadCalled = true; return { video: { id: "yt_1" } }; } }, async ({ baseUrl }) => {
    const response = await fetch(baseUrl + "/api/hand-of-god/youtube/ventures/5/upload", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validBody())
    });
    const payload = await response.json();
    assert.equal(response.status, 403);
    assert.equal(payload.code, "YOUTUBE_UPLOAD_SCOPE_MISSING");
    assert.equal(uploadCalled, false);
  });
});

test("YouTube upload blocks duplicate submissions for the same generated video", async () => {
  let uploadCalled = false;
  await withServer({
    existingUpload: { id: 77, status: "completed", youtube_video_id: "yt_existing" },
    uploadImpl: async () => { uploadCalled = true; return { video: { id: "yt_1" } }; }
  }, async ({ baseUrl }) => {
    const response = await fetch(baseUrl + "/api/hand-of-god/youtube/ventures/5/upload", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validBody())
    });
    const payload = await response.json();
    assert.equal(response.status, 409);
    assert.equal(payload.code, "CREATOR_SOURCE_VIDEO_ALREADY_SUBMITTED");
    assert.equal(payload.upload.youtube_video_id, "yt_existing");
    assert.equal(uploadCalled, false);
  });
});

test("completed video picker returns only videos belonging to the authenticated user", async () => {
  await withServer({
    completedVideos: [
      { user_id: 42, provider_id: "video_mine123", prompt: "My video", status: "completed" },
      { user_id: 99, provider_id: "video_other123", prompt: "Other video", status: "completed" }
    ]
  }, async ({ baseUrl, state }) => {
    const response = await fetch(baseUrl + "/api/hand-of-god/youtube/videos?limit=10");
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(payload.videos.map(video => video.provider_id), ["video_mine123"]);
    const query = state.queries.find(item => item.sql.includes("SELECT provider_id,prompt,status,created_at,updated_at"));
    assert.equal(query.params[0], 42);
  });
});

test("YouTube upload requires explicit synthetic-media and audience declarations", async () => {
  let uploadCalled = false;
  await withServer({ uploadImpl: async () => { uploadCalled = true; return { video: { id: "yt_1" } }; } }, async ({ baseUrl }) => {
    const body = validBody();
    delete body.containsSyntheticMedia;
    const response = await fetch(baseUrl + "/api/hand-of-god/youtube/ventures/5/upload", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    const payload = await response.json();
    assert.equal(response.status, 400);
    assert.equal(payload.code, "CREATOR_UPLOAD_DISCLOSURE_REQUIRED");
    assert.equal(uploadCalled, false);
  });
});
