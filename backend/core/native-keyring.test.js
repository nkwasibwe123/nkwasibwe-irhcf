"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeKeyring, generateRootSecret, PURPOSES } = require("./native-keyring");

const ROOT = "test-only-root-secret-with-more-than-32-bytes-of-entropy";

test("native keyring derives stable, purpose-separated keys", () => {
  const ring = createNativeKeyring({ rootSecret: ROOT });
  const a = ring.deriveKey("credentials");
  const b = ring.deriveKey("credentials");
  const c = ring.deriveKey("oauth-context");
  assert.equal(a.length, 32);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  assert.equal(ring.fingerprint("credentials").length, 16);
});

test("native keyring isolates root secrets and key versions", () => {
  const a = createNativeKeyring({ rootSecret: ROOT, version: 1 });
  const b = createNativeKeyring({ rootSecret: ROOT + "-changed", version: 1 });
  const c = createNativeKeyring({ rootSecret: ROOT, version: 2 });
  assert.notDeepEqual(a.deriveKey("device-binding"), b.deriveKey("device-binding"));
  assert.notDeepEqual(a.deriveKey("device-binding"), c.deriveKey("device-binding"));
});

test("native keyring rejects missing or weak roots and unsupported purposes", () => {
  assert.throws(() => createNativeKeyring({ rootSecret: "" }), e => e.code === "NATIVE_KEYRING_ROOT_MISSING");
  assert.throws(() => createNativeKeyring({ rootSecret: "too-short" }), e => e.code === "NATIVE_KEYRING_ROOT_WEAK");
  const ring = createNativeKeyring({ rootSecret: ROOT });
  assert.throws(() => ring.deriveKey("unknown"), e => e.code === "NATIVE_KEY_PURPOSE_UNSUPPORTED");
  assert.throws(() => ring.deriveKey("credentials", { bytes: 8 }), RangeError);
});

test("native keyring metadata never returns key material", () => {
  const ring = createNativeKeyring({ rootSecret: ROOT });
  const metadata = ring.describe();
  assert.equal(metadata.rootSecretExposed, false);
  assert.deepEqual(metadata.purposes, PURPOSES);
  assert.equal(JSON.stringify(metadata).includes(ROOT), false);
});

test("root-secret generator returns a 256-bit base64url secret", () => {
  const secret = generateRootSecret();
  assert.match(secret, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(secret, generateRootSecret());
});
