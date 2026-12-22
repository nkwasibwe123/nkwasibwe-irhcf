"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createHandOfGodRouter } = require("./hand-of-god");

async function withServer(run) {
  const state = { queries: [], ventures: [], nextId: 1 };
  const pool = {
    async query(sql, params = []) {
      state.queries.push({ sql, params });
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
    }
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
