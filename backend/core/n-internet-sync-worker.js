"use strict";

function createNInternetSyncWorker(options = {}) {
  const queue = options.queue;
  const handlers = options.handlers;
  if (!queue || typeof queue.claim !== "function" || typeof queue.acknowledge !== "function" || typeof queue.retry !== "function" || typeof queue.markConflict !== "function") {
    throw new TypeError("A compatible N-Internet offline queue is required.");
  }
  if (!handlers || typeof handlers !== "object" || Array.isArray(handlers)) throw new TypeError("An explicit operation handler map is required.");
  const intervalMs = options.intervalMs ?? 5000;
  const batchSize = options.batchSize ?? 10;
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1000 || intervalMs > 60_000) throw new RangeError("intervalMs must be between 1000 and 60000.");
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 50) throw new RangeError("batchSize must be between 1 and 50.");
  const onEvent = typeof options.onEvent === "function" ? options.onEvent : () => {};
  let timer = null;
  let running = false;
  let stopped = true;
  let active = Promise.resolve();
  let lastRunAt = null;
  let lastError = null;

  function emit(type, details = {}) {
    try { onEvent(Object.freeze({ type, at:Date.now(), ...details })); } catch { /* observers cannot stop the worker */ }
  }

  async function runOnce() {
    if (running) return { skipped:true, reason:"already_running" };
    running = true;
    const summary = { claimed:0, succeeded:0, retried:0, conflicts:0, unsupported:0 };
    try {
      const items = await queue.claim(batchSize);
      summary.claimed = items.length;
      for (const item of items) {
        const handler = handlers[item.type];
        if (typeof handler !== "function") {
          await queue.retry(item.id, "NO_APPROVED_HANDLER", item.leaseToken);
          summary.unsupported += 1;
          summary.retried += 1;
          emit("operation_held", { id:item.id, code:"NO_APPROVED_HANDLER" });
          continue;
        }
        try {
          const result = await handler(Object.freeze({
            id:item.id,
            idempotencyKey:item.idempotencyKey,
            payload:item.payload,
            attempts:item.attempts
          }));
          if (result && result.status === "conflict") {
            await queue.markConflict(item.id, {
              code:result.code || "VERSION_CONFLICT",
              serverVersion:result.serverVersion
            }, item.leaseToken);
            summary.conflicts += 1;
            emit("conflict_held", { id:item.id, code:result.code || "VERSION_CONFLICT" });
          } else if (result && result.status === "retry") {
            await queue.retry(item.id, result.code || "HANDLER_RETRY", item.leaseToken);
            summary.retried += 1;
            emit("operation_retry_scheduled", { id:item.id, code:result.code || "HANDLER_RETRY" });
          } else {
            const acknowledged = await queue.acknowledge(item.id, item.leaseToken);
            if (acknowledged) {
              summary.succeeded += 1;
              emit("operation_completed", { id:item.id });
            } else {
              summary.retried += 1;
              emit("lease_expired_before_ack", { id:item.id });
            }
          }
        } catch (error) {
          const code = String(error && error.code || "HANDLER_FAILED").replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 80);
          await queue.retry(item.id, code, item.leaseToken).catch(() => false);
          summary.retried += 1;
          emit("operation_retry_scheduled", { id:item.id, code });
        }
      }
      lastRunAt = Date.now();
      lastError = null;
      return Object.freeze(summary);
    } catch (error) {
      lastError = String(error && error.code || "QUEUE_UNAVAILABLE").slice(0, 80);
      emit("queue_unavailable", { code:lastError });
      return Object.freeze({ ...summary, failed:true, code:lastError });
    } finally {
      running = false;
    }
  }

  function schedule() {
    if (stopped) return;
    timer = setTimeout(async () => {
      active = runOnce();
      await active;
      schedule();
    }, intervalMs);
  }

  async function start() {
    if (!stopped) return status();
    stopped = false;
    emit("worker_started");
    active = runOnce();
    await active;
    schedule();
    return status();
  }

  async function stop() {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = null;
    await active.catch(() => {});
    emit("worker_stopped");
    return status();
  }

  function status() {
    return Object.freeze({
      running:!stopped,
      processing:running,
      intervalMs,
      batchSize,
      lastRunAt,
      lastError,
      automaticRetries:"bounded_exponential_backoff_in_queue",
      allowedOperationTypes:Object.keys(handlers).sort()
    });
  }

  return Object.freeze({ start, stop, runOnce, status, getRuntimeState:status });
}

module.exports = { createNInternetSyncWorker };
