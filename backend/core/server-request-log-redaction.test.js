"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const server = fs.readFileSync("backend/server.js", "utf8");

test("server audit and error paths never log raw request URLs", () => {
  assert.doesNotMatch(server, /req\??\.originalUrl/);
  assert.doesNotMatch(server, /req\??\.url\b/);
  assert.match(server, /path:\s*req\??\.path/g);
});

test("server path logging uses Express pathname without query parameters", () => {
  const paths = [...server.matchAll(/path:\s*req\??\.path/g)];
  assert.ok(paths.length >= 8, "all request audit/error path fields should use req.path");
});
