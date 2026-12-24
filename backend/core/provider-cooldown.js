"use strict";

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

module.exports = { applyProviderCooldown, clearProviderCooldown };
