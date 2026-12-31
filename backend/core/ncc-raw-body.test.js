"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { captureNccRawBody } = require("./ncc-raw-body");

test("captures exact JSON request bytes without reserializing parsed data", async () => {
  const app = express();
  app.use(express.json({ verify: captureNccRawBody }));
  app.post("/", (req, res) => res.json({
    parsed: req.body,
    raw: req.rawBody.toString("utf8")
  }));
  const server = app.listen(0, "127.0.0.1");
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

test("captures empty request bodies as an empty buffer", () => {
  const req = {};
  captureNccRawBody(req, {}, Buffer.alloc(0));
  assert.equal(Buffer.isBuffer(req.rawBody), true);
  assert.equal(req.rawBody.length, 0);
});
