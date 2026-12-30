"use strict";

/**
 * Owns the HTTP Server-Sent Events (SSE) framing used by /api/chat.
 * It deliberately knows nothing about authentication, agents, providers, or billing.
 */
function beginChatEventStream(res) {
  if (!res || typeof res.write !== "function" || typeof res.end !== "function") {
    throw new TypeError("A writable HTTP response is required.");
  }

  res.status(200);
  res.set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no"
  });
  res.flushHeaders?.();

  let ended = false;
  let disconnected = Boolean(res.destroyed);
  const markDisconnected = () => { disconnected = true; };
  res.once?.("close", markDisconnected);

  function write(payload) {
    if (ended || disconnected || res.writableEnded || res.destroyed) return false;
    try {
      res.write("data: " + JSON.stringify(payload) + "\n\n");
      return true;
    } catch {
      disconnected = true;
      return false;
    }
  }

  function end(payload) {
    if (ended) return false;
    const wrote = payload === undefined ? !disconnected : write(payload);
    ended = true;
    if (!disconnected && !res.writableEnded && !res.destroyed) {
      try { res.end(); } catch { disconnected = true; }
    }
    return wrote;
  }

  return Object.freeze({
    write,
    end,
    get ended() { return ended; },
    get disconnected() { return disconnected; }
  });
}

module.exports = { beginChatEventStream };
