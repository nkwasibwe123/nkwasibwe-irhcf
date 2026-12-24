"use strict";

const DEFAULT_HEARTBEAT_INTERVAL_MS = 15000;

/**
 * Keep an established SSE response alive while upstream model generation is
 * working. SSE comments are ignored by EventSource and by the chat data parser.
 * The returned stop function is idempotent and is safe after client disconnect.
 */
function startSseHeartbeat(response, options = {}) {
  if (!response || typeof response.write !== "function") return () => {};

  const setIntervalImpl = options.setIntervalImpl || setInterval;
  const clearIntervalImpl = options.clearIntervalImpl || clearInterval;
  const intervalMs = Math.max(
    1000,
    Math.min(60000, Number(options.intervalMs) || DEFAULT_HEARTBEAT_INTERVAL_MS)
  );

  let stopped = false;
  let timer = null;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer !== null) clearIntervalImpl(timer);
    response.off?.("close", stop);
    response.removeListener?.("close", stop);
  };

  timer = setIntervalImpl(() => {
    if (stopped || response.writableEnded || response.destroyed) {
      stop();
      return;
    }
    try {
      response.write(": keep-alive\\n\\n");
    } catch {
      stop();
    }
  }, intervalMs);

  timer?.unref?.();
  response.once?.("close", stop);
  return stop;
}

module.exports = { DEFAULT_HEARTBEAT_INTERVAL_MS, startSseHeartbeat };
