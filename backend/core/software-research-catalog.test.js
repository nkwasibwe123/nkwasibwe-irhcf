"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeSoftwareProduct, normalizeEvidenceSource, validateComparisonSet } = require("./software-research-catalog");

const product = (name, index) => ({
  name, family: "software_development", officialUrl: "https://example" + index + ".com",
  capabilities: ["code_review"], sources: [{ url: "https://docs.example" + index + ".com", sourceType: "official_docs" }]
});

test("normalizes product records and deduplicates capabilities", () => {
  const result = normalizeSoftwareProduct({ ...product("Agent A", 1), capabilities: ["Code Review", "code_review", "Tests"] });
  assert.equal(result.key, "agent_a");
  assert.deepEqual(result.capabilities, ["code_review", "tests"]);
  assert.equal(result.status, "DISCOVERED");
});

test("rejects invalid or insecure official URLs", () => {
  assert.throws(() => normalizeSoftwareProduct({ ...product("Agent A", 1), officialUrl: "http://example.com" }), /HTTPS/);
  assert.throws(() => normalizeEvidenceSource({ url: "javascript:alert(1)" }), /valid URL|HTTPS/);
});

test("requires five distinct products and primary evidence", () => {
  const insufficient = validateComparisonSet([product("A", 1), product("B", 2)], { family: "software_development", capability: "code_review" });
  assert.equal(insufficient.valid, false);
  assert.ok(insufficient.issues.includes("INSUFFICIENT_DISTINCT_PRODUCTS"));
  const complete = validateComparisonSet(["A", "B", "C", "D", "E"].map((name, i) => product(name, i)), { family: "software_development", capability: "code_review" });
  assert.equal(complete.valid, true);
  assert.equal(complete.distinctProductCount, 5);
});

test("rejects mixed families and unsupported target capability", () => {
  const items = ["A", "B", "C", "D", "E"].map((name, i) => product(name, i));
  items[4].family = "ai_assistant";
  const mixed = validateComparisonSet(items, { family: "software_development", capability: "code_review" });
  assert.ok(mixed.issues.includes("MIXED_PRODUCT_FAMILIES"));
});

test("normalizes unknown API availability without assuming an API", () => {
  const result = normalizeSoftwareProduct(product("Agent Z", 9));
  assert.equal(result.apiAvailability, "unknown");
});
