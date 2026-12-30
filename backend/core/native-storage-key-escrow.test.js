"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeStorageKeyEscrow, MAX_ENVELOPE_BYTES } = require("./native-storage-key-escrow");

const keys = new Map([
  ["old-v1", Buffer.alloc(32, 21)],
  ["active-v2", Buffer.alloc(32, 22)]
]);
const passphrase = "correct horse battery staple 2026";

test("exports only explicitly selected keys and imports the protected keyring", () => {
  const escrow = createNativeStorageKeyEscrow();
  const envelope = escrow.exportKeyring({
    keyProvider: id => keys.get(id),
    keyIds: ["active-v2", "old-v1"],
    passphrase
  });
  assert.equal(Buffer.isBuffer(envelope), true);
  assert.equal(envelope.toString("utf8").includes(keys.get("old-v1").toString("base64url")), false);
  const imported = escrow.importKeyring({ envelope, passphrase });
  assert.deepEqual(imported.keyIds, ["active-v2", "old-v1"]);
  assert.equal(imported.keyring["old-v1"], keys.get("old-v1").toString("base64url"));
  assert.equal(imported.keyring["active-v2"], keys.get("active-v2").toString("base64url"));
  assert.equal(Object.isFrozen(imported), true);
  assert.equal(Object.isFrozen(imported.keyring), true);
});

test("escrow rejects a wrong passphrase and authenticated-envelope tampering", () => {
  const escrow = createNativeStorageKeyEscrow();
  const envelope = escrow.exportKeyring({
    keyProvider: id => keys.get(id),
    keyIds: ["active-v2"],
    passphrase
  });
  assert.throws(() => escrow.importKeyring({ envelope, passphrase: "wrong passphrase entirely" }),
    { code: "N_STORAGE_ESCROW_AUTH_FAILED" });

  const parsed = JSON.parse(envelope.toString("utf8"));
  parsed.ciphertext = Buffer.from(parsed.ciphertext, "base64").map((byte, index) => index === 0 ? byte ^ 1 : byte).toString("base64");
  assert.throws(() => escrow.importKeyring({ envelope: Buffer.from(JSON.stringify(parsed)), passphrase }),
    { code: "N_STORAGE_ESCROW_AUTH_FAILED" });
});

test("escrow requires explicit valid key IDs, available 32-byte keys, and a strong-length passphrase", () => {
  const escrow = createNativeStorageKeyEscrow();
  assert.throws(() => escrow.exportKeyring({ keyProvider: id => keys.get(id), keyIds: ["active-v2"], passphrase: "short" }),
    { code: "N_STORAGE_ESCROW_PASSPHRASE_INVALID" });
  assert.throws(() => escrow.exportKeyring({ keyProvider: id => keys.get(id), keyIds: [], passphrase }),
    { code: "N_STORAGE_ESCROW_INPUT_INVALID" });
  assert.throws(() => escrow.exportKeyring({ keyProvider: id => keys.get(id), keyIds: ["not-present"], passphrase }),
    { code: "N_STORAGE_KEY_INVALID" });
  assert.throws(() => escrow.importKeyring({ envelope: Buffer.from("{}"), passphrase }),
    { code: "N_STORAGE_ESCROW_INVALID" });
});

test("escrow rejects oversized envelopes before parsing or deriving keys", () => {
  const escrow = createNativeStorageKeyEscrow();
  assert.throws(() => escrow.importKeyring({
    envelope: Buffer.alloc(MAX_ENVELOPE_BYTES + 1, 0x20),
    passphrase
  }), { code: "N_STORAGE_ESCROW_INVALID" });
  assert.throws(() => escrow.importKeyring({
    envelope: "x".repeat(MAX_ENVELOPE_BYTES + 1),
    passphrase
  }), { code: "N_STORAGE_ESCROW_INVALID" });
  assert.throws(() => escrow.importKeyring({
    envelope: { toString: () => "{}" },
    passphrase
  }), { code: "N_STORAGE_ESCROW_INVALID" });
});
