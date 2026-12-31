"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { captureNccRawBody } = require("./ncc-raw-body");

function buildApp() {
  const app = express();
  app.use((req, res, next) => {
    req.rawBody = Buffer.alloc(0);
    next();
  });
  app.use(express.json({ verify: captureNccRawBody }));
  app.post("/", (req, res) => res.json({
    parsed: req.body ?? null,
    raw: req.rawBody.toString("utf8"),
    rawLength: req.rawBody.length
  }));
  return app;
}

test("captures exact JSON request bytes without reserializing parsed data", async () => {
  const server = buildApp().listen(0, "127.0.0.1");
  try {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{ "x" : 1 }'
    });
    const result = await response.json();
    assert.deepEqual(result.parsed, { x: 1 });
    assert.equal(result.raw, '{ "x" : 1 }');
    assert.notEqual(result.raw, JSON.stringify(result.parsed));
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("preserves an empty raw body when Express skips its verify hook", async () => {
  const server = buildApp().listen(0, "127.0.0.1");
  try {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/", {
      method: "POST",
      headers: { "content-length": "0" }
    });
    const result = await response.json();
    assert.equal(result.raw, "");
    assert.equal(result.rawLength, 0);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("capture helper rejects non-byte input", () => {
  assert.throws(() => captureNccRawBody({}, {}, { body: "not a buffer" }), /raw request bytes/);
});
