"use strict";

/**
 * Small customer-facing allowance indicator.
 * It renders only server-confirmed usage data. Missing endpoint, missing auth,
 * malformed data or network failure all fail closed (the battery stays hidden).
 *
 * Expected future API contract:
 * GET /api/billing/usage
 * { success: true, usage: { active: true, remainingPercent: 0..100 } }
 */
(() => {
  const API_BASE = "https://nkwasibwe-irhcf.onrender.com";
  const REFRESH_MS = 60000;
  const root = document.getElementById("usageBattery");
  const fill = document.getElementById("usageBatteryFill");
  const label = document.getElementById("usageBatteryLabel");
  if (!root || !fill || !label) return;

  function hide() {
    root.hidden = true;
    root.classList.remove("is-low", "is-medium");
    fill.style.width = "0%";
    label.textContent = "--%";
  }

  function render(payload) {
    const percent = Number(payload?.usage?.remainingPercent);
    if (payload?.success !== true || payload?.usage?.active !== true || !Number.isFinite(percent) || percent < 0 || percent > 100) {
      hide();
      return;
    }
    const rounded = Math.round(percent);
    root.hidden = false;
    root.classList.toggle("is-low", rounded <= 15);
    root.classList.toggle("is-medium", rounded > 15 && rounded <= 35);
    fill.style.width = rounded + "%";
    label.textContent = rounded + "%";
    root.setAttribute("aria-label", "Remaining paid usage: " + rounded + " percent");
    root.title = rounded <= 15
      ? "Usage is nearly finished"
      : rounded <= 35
        ? "Usage allowance is getting low"
        : "Remaining paid usage";
  }

  async function refresh() {
    const token = (() => {
      try { return localStorage.getItem("nkwasibwe_auth_token"); }
      catch (_) { return null; }
    })();
    if (!token) { hide(); return; }
    try {
      const response = await fetch(API_BASE + "/api/billing/usage", {
        method: "GET",
        headers: { Authorization: "Bearer " + token, Accept: "application/json" },
        cache: "no-store"
      });
      if (!response.ok) { hide(); return; }
      render(await response.json());
    } catch (_) {
      hide();
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refresh();
  });
  refresh();
  window.setInterval(refresh, REFRESH_MS);
  window.NkwasibweUsageBattery = Object.freeze({ render, hide });
})();
