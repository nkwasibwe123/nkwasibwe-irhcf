"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeSecretVault } = require("./n-rendering-power-secret-vault");

const key = "ab".repeat(32);

test("native secret vault encrypts and decrypts using AES-256-GCM and scoped AAD", () => {
  const vault = createNativeSecretVault(key);
  const encrypted = vault.encrypt({ serviceId: "service-1", name: "API_TOKEN", value: "private-value" });
  assert.notEqual(encrypted.ciphertext, Buffer.from("private-value").toString("base64"));
  assert.equal(vault.decrypt({ serviceId: "service-1", name: "API_TOKEN", encrypted }), "private-value");
  assert.throws(() => vault.decrypt({ serviceId: "service-2", name: "API_TOKEN", encrypted }));
  assert.throws(() => vault.decrypt({ serviceId: "service-1", name: "OTHER_TOKEN", encrypted }));
});

test("native secret vault rejects missing, malformed and non-32-byte keys", () => {
  assert.throws(() => createNativeSecretVault(), error => error.code === "N_RP_SECRET_VAULT_NOT_CONFIGURED");
  assert.throws(() => createNativeSecretVault("too-short"), error => error.code === "N_RP_INVALID_SECRET_KEY");
  assert.throws(() => createNativeSecretVault(Buffer.alloc(16)), error => error.code === "N_RP_INVALID_SECRET_KEY");
});

test("native secret vault validates secret name/value envelope and detects tampering", () => {
  const vault = createNativeSecretVault(key);
  assert.throws(() => vault.encrypt({ serviceId: "service-1", name: "API_TOKEN", value: "" }), error => error.code === "N_RP_INVALID_SECRET");
  assert.throws(() => vault.encrypt({ serviceId: "service-1", name: "API_TOKEN", value: "x".repeat(65537) }), error => error.code === "N_RP_INVALID_SECRET");
  const encrypted = vault.encrypt({ serviceId: "service-1", name: "API_TOKEN", value: "private-value" });
  encrypted.ciphertext = Buffer.from("tampered").toString("base64");
  assert.throws(() => vault.decrypt({ serviceId: "service-1", name: "API_TOKEN", encrypted }));
});
