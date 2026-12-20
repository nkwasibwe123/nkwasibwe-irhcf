"use strict";

/* Customer allowance indicator and hosted-checkout entry point.
   The 80/20 owner/service-fund accounting remains server-side and is never
   exposed through this customer API. */
(() => {
  const API_BASE = "https://nkwasibwe-irhcf.onrender.com";
  const REFRESH_MS = 60000;
  const root = document.getElementById("usageBattery");
  const fill = document.getElementById("usageBatteryFill");
  const label = document.getElementById("usageBatteryLabel");
  const recharge = document.getElementById("usageBatteryRecharge");
  const modal = document.getElementById("usagePaywall");
  const closeButton = document.getElementById("usagePaywallClose");
  const packagesRoot = document.getElementById("usagePackages");
  const message = document.getElementById("usagePaywallMessage");
  if (!root || !fill || !label) return;

  function tokenValue() {
    try { return localStorage.getItem("nkwasibwe_auth_token"); }
    catch (_) { return null; }
  }

  function hide() {
    root.hidden = true;
    root.classList.remove("is-low", "is-medium");
    fill.style.width = "0%";
    label.textContent = "--%";
    if (recharge) recharge.hidden = true;
  }

  function render(payload) {
    if (payload?.success !== true || !payload?.usage || typeof payload.usage.active !== "boolean") {
      hide();
      return;
    }
    if (payload.usage.active !== true) {
      root.hidden = true;
      root.classList.remove("is-low", "is-medium");
      fill.style.width = "0%";
      label.textContent = "0%";
      if (recharge) recharge.hidden = false;
      return;
    }
    const percent = Number(payload.usage.remainingPercent);
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
      hide();
      return;
    }
    const rounded = Math.floor(percent);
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
    if (recharge) recharge.hidden = rounded > 0;
  }

  function showMessage(value) {
    if (message) message.textContent = String(value || "");
  }

  function formatPrice(amountMinor, currency) {
    const zeroDecimal = ["RWF", "UGX", "XAF", "XOF", "JPY"].includes(currency);
    const amount = zeroDecimal ? amountMinor : amountMinor / 100;
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount);
    } catch (_) {
      return amount + " " + currency;
    }
  }

  async function startCheckout(item, button) {
    const token = tokenValue();
    if (!token) { showMessage("Please sign in before purchasing usage."); return; }
    button.disabled = true;
    showMessage("Preparing secure checkout…");
    const key = "irhcf-usage-" + (window.crypto?.randomUUID ? window.crypto.randomUUID() : Date.now() + "-" + Math.random().toString(36).slice(2));
    try {
      const response = await fetch(API_BASE + "/api/billing/checkout", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
          "Idempotency-Key": key
        },
        body: JSON.stringify({ packageId: item.id }),
        cache: "no-store"
      });
      const data = await response.json();
      if (!response.ok || data?.success !== true || typeof data.checkoutUrl !== "string" || !data.checkoutUrl.startsWith("https://")) {
        throw new Error(data?.error || "Secure checkout is not available yet.");
      }
      window.location.href = data.checkoutUrl;
    } catch (error) {
      button.disabled = false;
      showMessage(error?.message || "Checkout could not be started. Please try again.");
    }
  }

  async function openPaywall() {
    if (!modal || !packagesRoot) return;
    modal.hidden = false;
    packagesRoot.replaceChildren();
    showMessage("Loading available usage packages…");
    const token = tokenValue();
    if (!token) { showMessage("Sign in to view usage packages."); return; }
    try {
      const response = await fetch(API_BASE + "/api/billing/packages", {
        headers: { Authorization: "Bearer " + token, Accept: "application/json" },
        cache: "no-store"
      });
      const data = await response.json();
      if (!response.ok || data?.success !== true || !Array.isArray(data.packages)) {
        throw new Error("Usage packages could not be loaded.");
      }
      if (!data.packages.length) {
        showMessage("Usage packages are not configured yet. Please try again later.");
        return;
      }
      showMessage("Choose a package to continue.");
      for (const item of data.packages) {
        if (!item || typeof item.id !== "string" || !Number.isSafeInteger(Number(item.units)) ||
            !Number.isSafeInteger(Number(item.amountMinor)) || typeof item.currency !== "string") continue;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "usage-package-option";
        const copy = document.createElement("span");
        const title = document.createElement("strong");
        title.textContent = String(item.label || "Usage package");
        const detail = document.createElement("small");
        detail.textContent = Number(item.units).toLocaleString() + " usage credits";
        copy.append(title, detail);
        const price = document.createElement("strong");
        price.textContent = formatPrice(Number(item.amountMinor), item.currency);
        button.append(copy, price);
        button.addEventListener("click", () => startCheckout(item, button));
        packagesRoot.append(button);
      }
      if (!packagesRoot.children.length) showMessage("No valid usage packages are available.");
    } catch (error) {
      showMessage(error?.message || "Usage packages could not be loaded.");
    }
  }

  async function refresh() {
    const token = tokenValue();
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

  if (recharge) recharge.addEventListener("click", openPaywall);
  if (closeButton && modal) closeButton.addEventListener("click", () => { modal.hidden = true; });
  if (modal) modal.addEventListener("click", event => { if (event.target === modal) modal.hidden = true; });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refresh();
  });
  refresh();
  window.setInterval(refresh, REFRESH_MS);
  window.NkwasibweUsageBattery = Object.freeze({ render, hide, refresh, openPaywall });
})();
