"use strict";

const MAX_RETRY_AFTER_MS = 24 * 60 * 60 * 1000;

function parseRetryAfterMs(value, now = Date.now()) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, Math.round(value * 1000)));
  }
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return 0;
  if (/^\\d+(?:\\.\\d+)?$/.test(text)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, Math.round(Number(text) * 1000)));
  }
  const date = Date.parse(text);
  if (Number.isFinite(date)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, date - now));
  }
  let totalMs = 0;
  const units = [
    [/([0-9]+(?:\\.[0-9]+)?)\\s*h(?:ours?|r)?/i, 60 * 60 * 1000],
    [/([0-9]+(?:\\.[0-9]+)?)\\s*m(?:in(?:ute)?s?)?/i, 60 * 1000],
    [/([0-9]+(?:\\.[0-9]+)?)\\s*s(?:ec(?:ond)?s?)?/i, 1000]
  ];
  for (const [pattern, multiplier] of units) {
    const match = text.match(pattern);
    if (match) totalMs += Number(match[1]) * multiplier;
  }
  return Number.isFinite(totalMs)
    ? Math.min(MAX_RETRY_AFTER_MS, Math.max(0, Math.round(totalMs)))
    : 0;
}

function applyProviderCooldown(providerStates, providerName, cooldownUntil) {
  const name = String(providerName || "").trim().toLowerCase();
  const provider = providerStates && providerStates[name];
  const timestamp = Number(cooldownUntil);
  if (!provider || !Number.isFinite(timestamp) || timestamp <= 0) return false;
  provider.cooldownUntil = new Date(timestamp).toISOString();
  return true;
}

function clearProviderCooldown(providerStates, providerName) {
  const name = String(providerName || "").trim().toLowerCase();
  const provider = providerStates && providerStates[name];
  if (!provider) return false;
  provider.cooldownUntil = null;
  return true;
}

module.exports = { applyProviderCooldown, clearProviderCooldown, parseRetryAfterMs, MAX_RETRY_AFTER_MS };
