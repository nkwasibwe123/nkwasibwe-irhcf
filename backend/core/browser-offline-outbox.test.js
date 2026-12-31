const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const html = fs.readFileSync(path.join(__dirname, "../../friends.html"), "utf8");
const start = html.indexOf("const pendingMessageKey");
const end = html.indexOf("let messageMediaObjectUrls", start);
assert.notEqual(start, -1, "browser outbox source must exist in friends.html");
assert.notEqual(end, -1, "browser outbox source boundary must exist in friends.html");
const outboxSource = html.slice(start, end);

function createHarness(userId = 41, options = {}) {
  const store = options.store || new Map();
  const calls = [];
  const listeners = new Map();
  const context = {
    currentUserId: userId,
    activeConversation: options.activeConversation || "conversation-a",
    localStorage: {
      getItem(key) { return store.has(key) ? store.get(key) : null; },
      setItem(key, value) {
        if (options.storageThrows) throw new Error("storage unavailable");
        store.set(key, String(value));
      },
      removeItem(key) { store.delete(key); }
    },
    window: {
      crypto: {
        randomUUID: () => "123e4567-e89b-42d3-a456-426614174000",
        getRandomValues(bytes) { bytes.fill(7); return bytes; }
      },
      addEventListener(name, callback) { listeners.set(name, callback); }
    },
    navigator: { onLine: options.online !== false },
    token: () => "test-token",
    request: async (url, requestOptions) => {
      calls.push({ url, requestOptions });
      if (options.requestFails) throw new Error("network failure");
      return { ok: true };
    },
    loadMessages: async () => { calls.push({ loadMessages: true }); },
    encodeURIComponent,
    Uint8Array,
    Array,
    Number,
    String,
    JSON,
    Error
  };
  vm.runInNewContext(outboxSource + "\nglobalThis.__outbox = { readPendingMessages, writePendingMessages, enqueuePendingTextMessage, newClientMessageId, flushPendingMessages };", context);
  return { api: context.__outbox, store, calls, listeners };
}

function item(id, overrides = {}) {
  return { conversationId: "conversation-a", body: "Hello", clientMessageId: id, ...overrides };
}

test("outbox persists valid text and isolates data by account", () => {
  const first = createHarness(41);
  assert.equal(first.api.enqueuePendingTextMessage(item("123e4567-e89b-42d3-a456-426614174000")), true);
  assert.equal(first.api.readPendingMessages().length, 1);
  const second = createHarness(42, { store: first.store });
  assert.deepEqual(Array.from(second.api.readPendingMessages()), []);
});

test("outbox rejects invalid content, identifiers, and unresolved accounts", () => {
  const h = createHarness(41);
  assert.equal(h.api.enqueuePendingTextMessage(item("bad-id")), false);
  assert.equal(h.api.enqueuePendingTextMessage(item("123e4567-e89b-42d3-a456-426614174000", { body: "  " })), false);
  assert.equal(h.api.enqueuePendingTextMessage(item("123e4567-e89b-42d3-a456-426614174000", { body: "x".repeat(5001) })), false);
  assert.equal(createHarness(null).api.enqueuePendingTextMessage(item("123e4567-e89b-42d3-a456-426614174000")), false);
});

test("outbox is capped at 50 and refuses to overwrite pending messages", () => {
  const h = createHarness(41);
  const entries = Array.from({ length: 50 }, (_, i) => item("123e4567-e89b-42d3-a456-" + String(i).padStart(12, "0")));
  assert.equal(h.api.writePendingMessages(entries), true);
  assert.equal(h.api.enqueuePendingTextMessage(item("123e4567-e89b-42d3-a456-426614174000")), false);
  assert.equal(h.api.readPendingMessages().length, 50);
});

test("outbox rejects missing conversation IDs and invalid UUIDs before persistence", () => {
  const h = createHarness(41);
  assert.equal(h.api.enqueuePendingTextMessage(item("123e4567-e89b-42d3-a456-426614174000", { conversationId: "" })), false);
  assert.equal(h.api.enqueuePendingTextMessage(item("not-a-uuid")), false);
  assert.equal(h.api.readPendingMessages().length, 0);
});

test("outbox filters malformed persisted entries and caps oversized stored queues", () => {
  const h = createHarness(41);
  const valid = item("123e4567-e89b-42d3-a456-426614174000");
  const entries = Array.from({ length: 55 }, (_, i) => item("123e4567-e89b-42d3-a456-" + String(i).padStart(12, "0")));
  entries[3] = { body: "invalid", conversationId: "conversation-a", clientMessageId: "bad" };
  h.store.set("irhcf.social.pending-messages.v1.41", JSON.stringify([valid, ...entries]));
  assert.equal(h.api.readPendingMessages().length, 50);
  assert.equal(h.api.readPendingMessages().every(entry => entry.clientMessageId !== "bad"), true);
});

test("outbox deduplicates a queued client message ID even when full", () => {
  const h = createHarness(41);
  const entries = Array.from({ length: 50 }, (_, i) => item("123e4567-e89b-42d3-a456-" + String(i).padStart(12, "0")));
  assert.equal(h.api.writePendingMessages(entries), true);
  assert.equal(h.api.enqueuePendingTextMessage(entries[0]), true);
  assert.equal(h.api.readPendingMessages().length, 50);
});

test("outbox removes successfully sent messages and retains failed messages", async () => {
  const ok = createHarness(41);
  ok.api.enqueuePendingTextMessage(item("123e4567-e89b-42d3-a456-426614174000"));
  await ok.api.flushPendingMessages("conversation-a");
  assert.equal(ok.api.readPendingMessages().length, 0);
  assert.equal(ok.calls.filter(call => call.url).length, 1);

  const failed = createHarness(41, { requestFails: true });
  failed.api.enqueuePendingTextMessage(item("123e4567-e89b-42d3-a456-426614174000"));
  await failed.api.flushPendingMessages("conversation-a");
  assert.equal(failed.api.readPendingMessages().length, 1);
});

test("outbox does not flush while offline and ignores other conversations", async () => {
  const offline = createHarness(41, { online: false });
  offline.api.enqueuePendingTextMessage(item("123e4567-e89b-42d3-a456-426614174000"));
  await offline.api.flushPendingMessages("conversation-a");
  assert.equal(offline.calls.filter(call => call.url).length, 0);
  assert.equal(offline.api.readPendingMessages().length, 1);

  const other = createHarness(41);
  other.api.enqueuePendingTextMessage(item("123e4567-e89b-42d3-a456-426614174000", { conversationId: "conversation-b" }));
  await other.api.flushPendingMessages("conversation-a");
  assert.equal(other.calls.filter(call => call.url).length, 0);
  assert.equal(other.api.readPendingMessages().length, 1);
});

test("client message ID generator returns a UUID", () => {
  const h = createHarness(41);
  assert.match(h.api.newClientMessageId(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
});

test("outbox handles storage write failures without claiming persistence", () => {
  const h = createHarness(41, { storageThrows: true });
  assert.equal(h.api.writePendingMessages([item("123e4567-e89b-42d3-a456-426614174000")]), false);
  assert.equal(h.api.enqueuePendingTextMessage(item("123e4567-e89b-42d3-a456-426614174000")), false);
});
