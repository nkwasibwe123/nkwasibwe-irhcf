"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createHandOfGodRouter } = require("./hand-of-god");

async function withServer(run) {
  const state = { queries: [], ventures: [], createdTasks: [], nextId: 1 };
  const pool = {
    async query(sql, params = []) {
      state.queries.push({ sql, params });
      if (sql.includes("INSERT INTO hand_of_god_profiles")) {
        const [userId, goalsJson, preferencesJson, consentJson, supportNotes] = params;
        return { rows: [{
          user_id: userId,
          goals: JSON.parse(goalsJson),
          preferences: JSON.parse(preferencesJson),
          consent: JSON.parse(consentJson),
          support_notes: supportNotes,
          updated_at: new Date().toISOString()
        }] };
      }
      if (sql.includes("INSERT INTO hand_of_god_checkins")) {
        const [userId, mood, note, needsJson, safetyFlag] = params;
        const row = { id: 10, user_id: userId, mood, note, needs: JSON.parse(needsJson), safety_flag: safetyFlag, created_at: new Date().toISOString() };
        return { rows: [row] };
      }
      if (sql.includes("INSERT INTO hand_of_god_ventures")) {
        const [userId, platform, ventureName, status, planJson] = params;
        const row = {
          id: state.nextId++,
          user_id: userId,
          platform,
          venture_name: ventureName,
          status,
          plan: JSON.parse(planJson),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        };
        state.ventures.push(row);
        return { rows: [row] };
      }
      if (sql.includes("FROM hand_of_god_ventures")) {
        return {
          rows: state.ventures.filter(row => row.user_id === params[0]).slice(0, params[1])
        };
      }
      return { rows: [] };
    }
  };
  const app = express();
  app.use(express.json());
  app.use("/api/hand-of-god", createHandOfGodRouter({
    pool,
    authenticateToken(req, _res, next) {
      req.user = { id: 42 };
      next();
    },
    getTaskEngine: () => ({
      async createTask(input) {
        state.createdTasks.push(input);
        return { id: 77, status: "planned", progress: 0 };
      }
    })
  }));
  const server = app.listen(0);
  await new Promise(resolve => server.once("listening", resolve));
  const address = server.address();
  try {
    await run({ baseUrl: `http://127.0.0.1:${address.port}`, state });
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test("creator venture endpoint persists a user-scoped plan", async () => {
  await withServer(async ({ baseUrl, state }) => {
    const response = await fetch(baseUrl + "/api/hand-of-god/ventures/creator", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        platform: "youtube",
        ventureName: "Science Stories",
        niche: "Everyday science",
        audience: "Curious learners",
        channelIntent: "existing_channel"
      })
    });
    const payload = await response.json();
    assert.equal(response.status, 201);
    assert.equal(payload.venture.user_id, 42);
    assert.equal(payload.venture.status, "awaiting_oauth_connection");
    assert.ok(state.queries.some(query => query.sql.includes("CREATE TABLE IF NOT EXISTS hand_of_god_ventures")));
  });
});

test("creator venture list is scoped to the authenticated user", async () => {
  await withServer(async ({ baseUrl, state }) => {
    state.ventures.push({ id: 1, user_id: 42, venture_name: "Mine" });
    state.ventures.push({ id: 2, user_id: 99, venture_name: "Not mine" });
    const response = await fetch(baseUrl + "/api/hand-of-god/ventures");
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(payload.ventures.map(row => row.venture_name), ["Mine"]);
    const query = state.queries.find(item => item.sql.includes("FROM hand_of_god_ventures"));
    assert.equal(query.params[0], 42);
  });
});

test("creator venture endpoint rejects unsupported platforms", async () => {
  await withServer(async ({ baseUrl }) => {
    const response = await fetch(baseUrl + "/api/hand-of-god/ventures/creator", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        platform: "unsupported",
        ventureName: "Test",
        niche: "Test",
        audience: "Test"
      })
    });
    const payload = await response.json();
    assert.equal(response.status, 400);
    assert.equal(payload.code, "INVALID_CREATOR_VENTURE");
  });
});

test("wellbeing check-in is saved to the authenticated user and returns safety guidance when requested", async () => {
  await withServer(async ({ baseUrl, state }) => {
    const response = await fetch(baseUrl + "/api/hand-of-god/check-ins", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mood: "unsafe",
        note: "I need help planning a safer next step.",
        needs: ["safety", "wellbeing"],
        safetyFlag: true
      })
    });
    const payload = await response.json();
    assert.equal(response.status, 201);
    assert.equal(payload.checkIn.user_id, 42);
    assert.equal(payload.checkIn.mood, "unsafe");
    assert.equal(payload.checkIn.safety_flag, true);
    assert.match(payload.safetyGuidance, /contact local emergency services or a trusted person/);
    const query = state.queries.find(item => item.sql.includes("INSERT INTO hand_of_god_checkins"));
    assert.equal(query.params[0], 42);
  });
});

test("personal profile goals and personalization consent are stored per user", async () => {
  await withServer(async ({ baseUrl, state }) => {
    const response = await fetch(baseUrl + "/api/hand-of-god/profile", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        goals: ["Learn AI", "Build a business"],
        preferences: { language: "Kinyarwanda", communicationStyle: "clear", routine: "Study in the morning", arbitraryField: "should not be stored" },
        consent: { personalization: true },
        supportNotes: "Keep explanations practical."
      })
    });
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(payload.profile.goals, ["Learn AI", "Build a business"]);
    assert.equal(payload.profile.consent.personalization, true);
    assert.equal("arbitraryField" in payload.profile.preferences, false);
    assert.equal(payload.profile.user_id, 42);
    const query = state.queries.find(item => item.sql.includes("INSERT INTO hand_of_god_profiles"));
    assert.equal(query.params[0], 42);
  });
});


test("Hand of God support plan queues an authenticated task for Main Auto N Control", async () => {
  await withServer(async ({ baseUrl, state }) => {
    const response = await fetch(baseUrl + "/api/hand-of-god/support/plan", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        area: "study",
        situation: "I need a realistic plan to learn software development.",
        desiredOutcome: "Build and test a small app."
      })
    });
    const payload = await response.json();
    assert.equal(response.status, 202);
    assert.equal(payload.success, true);
    assert.equal(payload.queued, true);
    assert.equal(payload.task.id, 77);
    assert.equal(state.createdTasks.length, 1);
    assert.equal(state.createdTasks[0].userId, 42);
    assert.equal(state.createdTasks[0].metadata.source, "hand_of_god_support");
    assert.match(state.createdTasks[0].task, /Build and test a small app/);
    assert.equal(state.createdTasks[0].metadata.requiresUserApprovalForExternalActions, true);
  });
});
