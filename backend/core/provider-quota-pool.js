"use strict";

/**
 * Durable, quota-aware provider pool.
 * Cooldowns are provider-local; no provider's contractual quota is transferred.
 * The optional PostgreSQL store survives backend restarts and coordinates status
 * across instances sharing the same database.
 */
const DEFAULT_QUOTA_COOLDOWN_MS = 15_000;
const MAX_QUOTA_COOLDOWN_MS = 2 * 60 * 60 * 1000;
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
    maxQuotaCooldownMs = MAX_QUOTA_COOLDOWN_MS, transientCooldownMs = DEFAULT_TRANSIENT_COOLDOWN_MS,
    store = null, logger = console } = {}) {
    this.now = now;
    this.defaultQuotaCooldownMs = Math.max(1000, Number(defaultQuotaCooldownMs) || DEFAULT_QUOTA_COOLDOWN_MS);
    this.maxQuotaCooldownMs = Math.max(this.defaultQuotaCooldownMs, Number(maxQuotaCooldownMs) || MAX_QUOTA_COOLDOWN_MS);
    this.transientCooldownMs = Math.max(1000, Number(transientCooldownMs) || DEFAULT_TRANSIENT_COOLDOWN_MS);
    this.store = store;
    this.logger = logger;
    this.states = new Map();
    this.initialization = null;
    this.writeQueues = new Map();
    this.lastRefreshAt = 0;
    this.refreshIntervalMs = 5000;
  }
  async initialize() {
    if (!this.initialization) {
      this.initialization = (async () => {
        if (!this.store || typeof this.store.loadAll !== "function") return;
        try {
          const rows = await this.store.loadAll();
          for (const row of rows || []) {
            const name = String(row.provider || "").trim().toLowerCase();
            if (!name) continue;
            this.states.set(name, {
              failures: Number(row.failures) || 0,
              quotaFailures: Number(row.quotaFailures) || 0,
              cooldownUntil: Number(row.cooldownUntil) || 0,
              lastFailureAt: row.lastFailureAt == null ? null : Number(row.lastFailureAt),
              lastSuccessAt: row.lastSuccessAt == null ? null : Number(row.lastSuccessAt),
              lastFailureCode: row.lastFailureCode || null
            });
          }
        } catch (error) {
          this.logger.warn?.("[AI_QUOTA] Durable quota state unavailable; using in-process fallback.", String(error?.message || error).slice(0, 200));
        }
      })();
    }
    await this.initialization;
  }
  async refresh() {
    await this.initialize();
    if (!this.store || typeof this.store.loadAll !== "function") return;
    const now = this.now();
    if (now - this.lastRefreshAt < this.refreshIntervalMs) return;
    this.lastRefreshAt = now;
    try {
      const rows = await this.store.loadAll();
      for (const row of rows || []) {
        const name = String(row.provider || "").trim().toLowerCase();
        if (!name) continue;
        this.states.set(name, {
          failures: Number(row.failures) || 0,
          quotaFailures: Number(row.quotaFailures) || 0,
          cooldownUntil: Number(row.cooldownUntil) || 0,
          lastFailureAt: row.lastFailureAt == null ? null : Number(row.lastFailureAt),
          lastSuccessAt: row.lastSuccessAt == null ? null : Number(row.lastSuccessAt),
          lastFailureCode: row.lastFailureCode || null
        });
      }
    } catch (error) {
      this.logger.warn?.("[AI_QUOTA] Shared quota refresh failed; retaining cached state.", String(error?.message || error).slice(0, 200));
    }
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
  async persist(provider) {
    if (!this.store || typeof this.store.saveState !== "function") return;
    const name = String(provider || "").trim().toLowerCase();
    const previous = this.writeQueues.get(name) || Promise.resolve();
    const next = previous.catch(() => {}).then(() => {
      const state = this.getState(name);
      return this.store.saveState({ provider: name, ...state });
    }).catch(error => {
      this.logger.warn?.("[AI_QUOTA] Could not persist provider state.", name, String(error?.message || error).slice(0, 200));
    });
    this.writeQueues.set(name, next);
    await next;
  }
  isCoolingDown(provider) {
    const state = this.getState(provider);
    return Boolean(state && state.cooldownUntil > this.now());
  }
  async recordFailure(provider, error) {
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
      const cooldown = supplied === null ? exponential : supplied;
      state.cooldownUntil = Math.max(state.cooldownUntil,
        this.now() + Math.min(this.maxQuotaCooldownMs, cooldown));
    } else if (isTransientFailure(error)) {
      state.cooldownUntil = Math.max(state.cooldownUntil, this.now() + this.transientCooldownMs);
    }
    await this.persist(provider);
    return this.getStatus(provider);
  }
  async recordSuccess(provider) {
    const state = this.getState(provider);
    if (!state) return null;
    state.lastSuccessAt = this.now();
    state.failures = 0;
    state.quotaFailures = 0;
    state.cooldownUntil = 0;
    state.lastFailureCode = null;
    await this.persist(provider);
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
      nextProbeAt: state.cooldownUntil ? new Date(state.cooldownUntil).toISOString() : null,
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
