"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function createHarness({ token = "test-token", response = { success: true, usage: { active: true, remainingPercent: 74 } } } = {}) {
  const classes = new Set();
  const root = {
    hidden: true, title: "", attributes: {},
    classList: {
      add(name) { classes.add(name); },
      remove(...names) { names.forEach(name => classes.delete(name)); },
      toggle(name, force) { if (force) classes.add(name); else classes.delete(name); },
      contains(name) { return classes.has(name); }
    },
    setAttribute(name, value) { this.attributes[name] = value; }
  };
  const fill = { style: { width: "0%" } };
  const label = { textContent: "--%" };
  const listeners = {};
  const document = {
    hidden: false,
    getElementById(id) { return ({ usageBattery: root, usageBatteryFill: fill, usageBatteryLabel: label })[id] || null; },
    addEventListener(name, callback) { listeners[name] = callback; }
  };
  const context = {
    document,
    localStorage: { getItem() { return token; } },
    fetch: async () => ({ ok: true, async json() { return response; } }),
    window: { setInterval() {}, NkwasibweUsageBattery: null },
    Number, Math, Object, Promise, String, setTimeout, clearTimeout
  };
  vm.runInNewContext(fs.readFileSync(require.resolve("./usage-battery.js"), "utf8"), context);
  return { root, fill, label, context };
}

test("usage battery renders only the server-confirmed percentage", async () => {
  const h = createHarness();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.root.hidden, false);
  assert.equal(h.fill.style.width, "74%");
  assert.equal(h.label.textContent, "74%");
  assert.equal(h.root.classList.contains("is-low"), false);
});

test("usage battery turns red at or below fifteen percent", () => {
  const h = createHarness();
  h.context.window.NkwasibweUsageBattery.render({ success: true, usage: { active: true, remainingPercent: 12 } });
  assert.equal(h.root.hidden, false);
  assert.equal(h.root.classList.contains("is-low"), true);
  assert.equal(h.fill.style.width, "12%");
});

test("usage battery stays hidden for missing or invalid server data", () => {
  const h = createHarness({ response: { success: false } });
  h.context.window.NkwasibweUsageBattery.render({ success: true, usage: { remainingPercent: 140 } });
  assert.equal(h.root.hidden, true);
  assert.equal(h.fill.style.width, "0%");
});
