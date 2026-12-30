"use strict";

/**
 * In-process quota-aware provider pool.
 * It does not create, borrow, or multiply contractual provider quota.
 * It avoids repeated calls to providers reporting quota exhaustion and
 * enables failover to other eligible providers. State is process-local.
 */
const DEFAULT_QUOTA_COOLDOWN_MS = 60_000;
const MAX_QUOTA_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const DEFAULT_TRANSIENT_COOLDOWN_MS = 5_000;

function boundedRetryAfterMs(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.min(MAX_QUOTA_COOLDOWN_MS, Math.ceil(seconds * 1000));
}
function isQuotaFailure(error) {
  const status = Number(error?.status);
  const code = String(error?.code || "").toUpperCase();
  const message = String(error?.message || "").toLowerCase();
  return status === 429 || /RATE_LIMIT|QUOTA_EXCEEDED|RESOURCE_EXHAUSTED|TOO_MANY_REQUESTS/.test(code) ||
    /quota exceeded|rate limit exceeded|resource exhausted/.test(message);
}
function isTransientFailure(error) {
  const status = Number(error?.status);
  return error?.retryable === true || status === 408 || status === 409 || status === 425 ||
    status === 429 || status >= 500 || error?.code === "PROVIDER_EXECUTION_TIMEOUT";
}
class ProviderQuotaPool {
  constructor({ now = () => Date.now(), defaultQuotaCooldownMs = DEFAULT_QUOTA_COOLDOWN_MS,
    maxQuotaCooldownMs = MAX_QUOTA_COOLDOWN_MS, transientCooldownMs = DEFAULT_TRANSIENT_COOLDOWN_MS } = {}) {
    this.now = now;
    this.defaultQuotaCooldownMs = Math.max(1000, Number(defaultQuotaCooldownMs) || DEFAULT_QUOTA_COOLDOWN_MS);
    this.maxQuotaCooldownMs = Math.max(this.defaultQuotaCooldownMs, Number(maxQuotaCooldownMs) || MAX_QUOTA_COOLDOWN_MS);
    this.transientCooldownMs = Math.max(1000, Number(transientCooldownMs) || DEFAULT_TRANSIENT_COOLDOWN_MS);
    this.states = new Map();
  }
  getState(provider) {
    const name = String(provider || "").trim().toLowerCase();
    if (!name) return null;
    if (!this.states.has(name)) this.states.set(name, {
      failures: 0, quotaFailures: 0, cooldownUntil: 0, lastFailureAt: null,
      lastSuccessAt: null, lastFailureCode: null
    });
    return this.states.get(name);
  }
  isCoolingDown(provider) {
    const state = this.getState(provider);
    return Boolean(state && state.cooldownUntil > this.now());
  }
  recordFailure(provider, error) {
    const state = this.getState(provider);
    if (!state) return null;
    state.failures += 1;
    state.lastFailureAt = this.now();
    state.lastFailureCode = String(error?.code || (error?.status ? "HTTP_" + error.status : "PROVIDER_ERROR")).slice(0, 100);
    if (isQuotaFailure(error)) {
      state.quotaFailures += 1;
      const supplied = boundedRetryAfterMs(error?.retryAfterSeconds);
      const exponential = Math.min(this.maxQuotaCooldownMs,
        this.defaultQuotaCooldownMs * (2 ** Math.min(8, state.quotaFailures - 1)));
      const cooldown = supplied === null ? exponential : Math.max(supplied, this.defaultQuotaCooldownMs);
      state.cooldownUntil = Math.max(state.cooldownUntil,
        this.now() + Math.min(this.maxQuotaCooldownMs, cooldown));
    } else if (isTransientFailure(error)) {
      state.cooldownUntil = Math.max(state.cooldownUntil, this.now() + this.transientCooldownMs);
    }
    return this.getStatus(provider);
  }
  recordSuccess(provider) {
    const state = this.getState(provider);
    if (!state) return null;
    state.lastSuccessAt = this.now();
    state.failures = 0;
    state.quotaFailures = 0;
    state.cooldownUntil = 0;
    state.lastFailureCode = null;
    return this.getStatus(provider);
  }
  getStatus(provider) {
    const name = String(provider || "").trim().toLowerCase();
    const state = this.getState(name);
    if (!state) return null;
    const remainingMs = Math.max(0, state.cooldownUntil - this.now());
    return {
      provider: name, coolingDown: remainingMs > 0,
      cooldownUntil: state.cooldownUntil ? new Date(state.cooldownUntil).toISOString() : null,
      retryAfterMs: remainingMs, failures: state.failures, quotaFailures: state.quotaFailures,
      lastFailureAt: state.lastFailureAt ? new Date(state.lastFailureAt).toISOString() : null,
      lastSuccessAt: state.lastSuccessAt ? new Date(state.lastSuccessAt).toISOString() : null,
      lastFailureCode: state.lastFailureCode
    };
  }
  getStatuses(providers = []) {
    return [...new Set((Array.isArray(providers) ? providers : []).map(item =>
      String(typeof item === "string" ? item : item?.provider || "").trim().toLowerCase()
    ).filter(Boolean))].map(name => this.getStatus(name));
  }
}
module.exports = { DEFAULT_QUOTA_COOLDOWN_MS, MAX_QUOTA_COOLDOWN_MS,
  DEFAULT_TRANSIENT_COOLDOWN_MS, boundedRetryAfterMs, isQuotaFailure, isTransientFailure, ProviderQuotaPool };
