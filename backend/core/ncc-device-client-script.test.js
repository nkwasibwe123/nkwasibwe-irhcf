"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

test("NCC device enrollment and signed request browser script parses", () => {
  const html = fs.readFileSync(path.join(__dirname, "../../friends.html"), "utf8");
  const anchor = 'const PREFIX="/api/payments/nkwasibwe-pay"';
  const index = html.indexOf(anchor);
  assert.notEqual(index, -1, "NCC client script anchor must exist");
  const start = html.lastIndexOf("<script>", index);
  const end = html.indexOf("</script>", index);
  assert.notEqual(start, -1, "NCC script opening tag must exist");
  assert.notEqual(end, -1, "NCC script closing tag must exist");
  const source = html.slice(start + "<script>".length, end);
  assert.match(source, /crypto\.subtle\.digest\("SHA-256"/);
  assert.match(source, /X-NCC-Signature/);
  assert.doesNotThrow(() => new vm.Script(source, { filename: "friends.html NCC device client" }));
});
