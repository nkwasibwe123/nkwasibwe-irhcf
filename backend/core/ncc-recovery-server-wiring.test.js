"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const source = fs.readFileSync("backend/server.js", "utf8");

test("server mounts NCC recovery only when secure runtime configuration is complete", () => {
  assert.match(source, /createNccRecoveryRuntime\(\{[\s\S]*?pool,[\s\S]*?bcrypt,[\s\S]*?authenticateToken/);
  assert.match(source, /if \(nccRecoveryRuntime\.enabled\) \{\s*app\.use\("\/api\/payments\/nkwasibwe-pay\/ncc\/device-recovery", nccRecoveryRuntime\.router\);\s*\}/);
});

test("server initializes NCC card schema before recovery-dependent schemas", () => {
  const card = source.indexOf("await ensureNccCardSchema(pool);");
  const recovery = source.indexOf("if (nccRecoveryRuntime.enabled) await nccRecoveryRuntime.ensureSchema();");
  assert.ok(card >= 0 && recovery > card);
});

test("ordinary NCC card router remains mounted independently of recovery configuration", () => {
  assert.match(source, /app\.use\("\/api\/payments\/nkwasibwe-pay", createNccCardRouter\(/);
});

test("server CORS allows the NCC device proof headers used by the browser client", () => {
  for (const header of ["X-NCC-Device-ID", "X-NCC-Timestamp", "X-NCC-Nonce", "X-NCC-Signature"]) {
    assert.ok(source.includes('"'+header+'"'), "missing CORS header "+header);
  }
});
