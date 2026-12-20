"use strict";
const assert = require("node:assert/strict");
const token = process.env.IRHCF_SANDBOX_RUNNER_TOKEN;
const base = process.env.IRHCF_SANDBOX_RUNNER_URL || "http://127.0.0.1:8080";
assert.ok(token, "runner token must be provided by CI");

async function execute(command, files) {
  const response = await fetch(base + "/v1/execute", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ protocolVersion: 1, command, timeoutMs: 30000, files })
  });
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.equal(result.isolation, "hardened_container");
  process.stdout.write(result.stdout || "");
}

(async () => {
  const health = await fetch(base + "/health");
  assert.equal(health.status, 200, "Docker daemon and worker image must be ready");

  await execute("node --test", [{
    name: "sandbox.test.js",
    content: [
      "const test = require('node:test');",
      "const assert = require('node:assert/strict');",
      "const fs = require('node:fs');",
      "const net = require('node:net');",
      "test('unprivileged uid', () => assert.equal(process.getuid(), 65532));",
      "test('writable disposable workspace', () => { fs.writeFileSync('check.txt', 'ok'); assert.equal(fs.readFileSync('check.txt', 'utf8'), 'ok'); });",
      "test('read-only root filesystem', () => assert.throws(() => fs.writeFileSync('/irhcf-rootfs-check', 'no')));",
      "test('network disabled', async () => await new Promise((resolve, reject) => {",
      " const s = net.createConnection({host:'1.1.1.1',port:443,timeout:2000});",
      " s.once('connect', () => { s.destroy(); reject(new Error('unexpected outbound network')); });",
      " s.once('error', resolve); s.once('timeout', () => { s.destroy(); resolve(); });",
      "}));"
    ].join("\n")
  }]);

  await execute("python -m unittest", [{
    name: "test_sandbox.py",
    content: [
      "import os, pathlib, socket, unittest",
      "class SandboxSmoke(unittest.TestCase):",
      " def test_unprivileged_uid(self): self.assertEqual(os.getuid(), 65532)",
      " def test_writable_workspace(self):",
      "  pathlib.Path('check.txt').write_text('ok'); self.assertEqual(pathlib.Path('check.txt').read_text(), 'ok')",
      " def test_read_only_rootfs(self):",
      "  with self.assertRaises(OSError): pathlib.Path('/irhcf-rootfs-check').write_text('no')",
      " def test_network_disabled(self):",
      "  s=socket.socket(); s.settimeout(2)",
      "  try: self.assertNotEqual(s.connect_ex(('1.1.1.1',443)),0)",
      "  finally: s.close()",
      "if __name__ == '__main__': unittest.main()"
    ].join("\n")
  }]);

  process.stdout.write("PASS: ephemeral Docker sandbox executed Node and Python tests with UID, writable workspace, read-only rootfs and network isolation checks.\n");
})().catch(error => {
  process.stderr.write(String(error && error.stack || error) + "\n");
  process.exitCode = 1;
});
