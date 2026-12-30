"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

const HTML = fs.readFileSync(path.join(__dirname, "../../friends.html"), "utf8");
const PANEL = HTML.indexOf('<section class="feed-panel" id="nccMemberGate"');
const SCRIPT_START = HTML.indexOf("<script>", PANEL);
const SCRIPT_END = HTML.indexOf("</script>", SCRIPT_START);
assert.ok(PANEL >= 0 && SCRIPT_START > PANEL && SCRIPT_END > SCRIPT_START);
const CLIENT_SCRIPT = HTML.slice(SCRIPT_START + "<script>".length, SCRIPT_END);
const SIGNING_SCRIPT = CLIENT_SCRIPT
  .replace(/async function readDeviceRecord\(\)\{[\s\S]*?\n function base64url/, "async function readDeviceRecord(){return testDeviceRecord;}\n function base64url")
  .replace('if(/\\/ncc\\/card(?:\\/issue)?$/.test(path)){', "if(true){");

function waitFor(predicate, timeoutMs = 1000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error("Timed out waiting for NCC browser client action."));
      setTimeout(poll, 0);
    };
    poll();
  });
}

test("real NCC card browser script signs GET and POST with its IndexedDB P-256 key", async () => {
  const pair = await crypto.webcrypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]
  );
  const publicJwk = await crypto.webcrypto.subtle.exportKey("jwk", pair.publicKey);
  const record = {
    privateKey: pair.privateKey,
    deviceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    publicJwk
  };
  const fetchCalls = [];
  const listeners = {};
  const elements = {
    nccGateForm: { hidden: false },
    nccGateCreate: { disabled: false, addEventListener(type, fn) { listeners[type] = fn; } },
    nccGateMessage: { textContent: "" },
    nccGateExisting: { hidden: true },
    nccGateNumber: { textContent: "" },
    nccGateCategory: { value: "7" },
    nccGateConsent: { checked: true }
  };
  const db = {
    objectStoreNames: { contains: () => true },
    transaction() {
      return { objectStore() { return { get(key) {
        const request = {};
        queueMicrotask(() => { request.result = key === "current" ? record : null; request.onsuccess?.(); });
        return request;
      } }; } };
    },
    close() {}
  };
  const indexedDB = {
    open() {
      const request = {};
      queueMicrotask(() => { request.result = db; request.onsuccess?.(); });
      return request;
    }
  };
  const localStorage = { getItem(key) { return key === "nkwasibwe_auth_token" ? "test-account-token" : null; } };
  const fetch = async (url, options = {}) => {
    fetchCalls.push({ url, options });
    const card = { memberNumber: "2508712345", status: "active" };
    return { ok: true, status: 200, json: async () => ({ success: true, card }) };
  };
  const window = { IRHCF_API_BASE_URL: "https://irhcf.example", __deviceRecord: record, addEventListener() {} };
  vm.runInNewContext(SIGNING_SCRIPT, {
    window, document: { getElementById: id => elements[id] || null },
    testDeviceRecord: record, localStorage, indexedDB, crypto: crypto.webcrypto, fetch, btoa,
    TextEncoder, Uint8Array, Date, setTimeout, clearTimeout, console
  }, { timeout: 1000 });

  await waitFor(() => fetchCalls.length >= 1);
  assert.equal(fetchCalls[0].url, "https://irhcf.example/api/payments/nkwasibwe-pay/ncc/card");
  assert.equal(fetchCalls[0].options.headers.Authorization, "Bearer test-account-token");
  assert.equal(fetchCalls[0].options.cache, "no-store");
  assert.equal(fetchCalls[0].options.credentials, "omit");

  assert.equal(typeof listeners.click, "function");
  await listeners.click();
  assert.equal(fetchCalls.length, 2);
  assert.equal(fetchCalls[1].url, "https://irhcf.example/api/payments/nkwasibwe-pay/ncc/card/issue");

  for (const [index, call] of fetchCalls.entries()) {
    const headers = call.options.headers;
    assert.equal(headers["X-NCC-Device-ID"], record.deviceId);
    const method = String(call.options.method || "GET").toUpperCase();
    const requestPath = new URL(call.url).pathname;
    const timestamp = headers["X-NCC-Timestamp"];
    const nonce = headers["X-NCC-Nonce"];
    const signature = headers["X-NCC-Signature"];
    assert.match(nonce, /^[A-Za-z0-9_-]{22,128}$/);
    assert.match(signature, /^[A-Za-z0-9_-]{80,100}$/);
    const bodyText = call.options.body === undefined ? "" : String(call.options.body);
    const bodyHash = crypto.createHash("sha256").update(bodyText, "utf8").digest("hex");
    const canonical = [method, requestPath, timestamp, nonce, bodyHash].join("\n");
    const valid = crypto.verify("sha256", Buffer.from(canonical, "utf8"),
      { key: crypto.createPublicKey({ key: publicJwk, format: "jwk" }), dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"));
    assert.equal(valid, true, "browser signature must verify against exact method/path/body");
    assert.equal(index === 0 ? method : method, index === 0 ? "GET" : "POST");
  }

  const post = fetchCalls[1];
  const altered = JSON.stringify({ confirmFreeCard: true, sexCode: "8", publicSexCodeConsent: true });
  const alteredHash = crypto.createHash("sha256").update(altered).digest("hex");
  const originalHeaders = post.options.headers;
  const originalCanonical = ["POST", new URL(post.url).pathname, originalHeaders["X-NCC-Timestamp"],
    originalHeaders["X-NCC-Nonce"], alteredHash].join("\n");
  assert.equal(crypto.verify("sha256", Buffer.from(originalCanonical),
    { key: crypto.createPublicKey({ key: publicJwk, format: "jwk" }), dsaEncoding: "ieee-p1363" },
    Buffer.from(originalHeaders["X-NCC-Signature"], "base64url")), false,
    "changing the card category/body must invalidate the original device signature");
});
