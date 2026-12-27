"use strict";

/**
 * Async audit bridge for synchronous HAND OF GOD runtimes.
 *
 * It wraps mutating public methods, forwards newly emitted in-memory audit
 * entries to a durable store, and blocks subsequent commands after a failed
 * append. The command's in-memory mutation may already have happened before
 * persistence fails; hosts must treat that runtime instance as quarantined
 * and rebuild it from an authoritative snapshot before resuming.
 */
function createHandOfGodAuditBridge(runtime, options = {}) {
  if (!runtime || typeof runtime !== "object") throw new TypeError("A runtime is required");
  if (!options.store || typeof options.store.append !== "function") throw new TypeError("A durable audit store is required");
  if (typeof options.actorIdForEvent !== "function") throw new TypeError("actorIdForEvent is required");
  if (typeof options.planIdForEvent !== "function") throw new TypeError("planIdForEvent is required");
  if (typeof options.readEvents !== "function") throw new TypeError("readEvents is required");
  if (!Array.isArray(options.mutatingMethods) || options.mutatingMethods.some(name => typeof name !== "string")) throw new TypeError("mutatingMethods must explicitly list mutating runtime methods");
  const mutatingMethods = new Set(options.mutatingMethods);

  const cursors = new Map();
  const initialCursor = Number.isSafeInteger(options.initialSequence) && options.initialSequence >= 0 ? options.initialSequence : 0;
  if (options.initialSequences !== undefined) {
    if (!options.initialSequences || typeof options.initialSequences !== "object" || Array.isArray(options.initialSequences)) throw new TypeError("initialSequences must be a partition-to-sequence object");
    for (const [partition, sequence] of Object.entries(options.initialSequences)) {
      if (!partition.trim() || !Number.isSafeInteger(sequence) || sequence < 0) throw new TypeError("Invalid initial audit partition checkpoint");
      cursors.set(partition, sequence);
    }
  }
  let blocked = null;
  let tail = Promise.resolve();
  const wrapped = {};

  async function persistNewEvents(result, method, args) {
    if (blocked) throw new Error("HAND OF GOD runtime is quarantined after an audit persistence failure: " + blocked.message);
    const partition = typeof options.partitionForCall === "function" ? options.partitionForCall(method, args) : "default";
    if (typeof partition !== "string" || !partition.trim()) throw new TypeError("partitionForCall must return a non-empty string");
    let cursor = cursors.has(partition) ? cursors.get(partition) : initialCursor;
    const events = await options.readEvents(runtime, method, args, cursor);
    if (!Array.isArray(events)) throw new TypeError("readEvents must return an array");
    for (const event of events) {
      const sequence = Number(event.sequence);
      if (!Number.isSafeInteger(sequence) || sequence <= cursor) continue;
      const planId = options.planIdForEvent(event, method, args);
      const actorId = options.actorIdForEvent(event, method, args);
      const eventType = String(event.type || event.event || event.action || "runtime_event")
        .toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80);
      try {
        await options.store.append({
          planId,
          actorId,
          eventType: eventType.length >= 2 ? eventType : "runtime_event",
          occurredAt: event.at || event.timestamp || new Date().toISOString(),
          details: {
            source: options.source || "hand_of_god_runtime",
            method,
            taskId: event.taskId || null,
            grantId: event.grantId || null,
            details: event.details || {}
          }
        });
        cursor = sequence;
        cursors.set(partition, cursor);
      } catch (error) {
        blocked = error instanceof Error ? error : new Error(String(error));
        throw new Error("Audit persistence failed; runtime quarantined", { cause: blocked });
      }
    }
    return result;
  }

  for (const key of Object.keys(runtime)) {
    const value = runtime[key];
    if (typeof value !== "function") {
      wrapped[key] = value;
      continue;
    }
    if (!mutatingMethods.has(key)) {
      wrapped[key] = value.bind(runtime);
      continue;
    }
    wrapped[key] = (...args) => {
      const execute = async () => {
        if (blocked) throw new Error("HAND OF GOD runtime is quarantined after an audit persistence failure: " + blocked.message);
        const result = value.apply(runtime, args);
        return persistNewEvents(result, key, args);
      };
      const operation = tail.then(execute);
      tail = operation.catch(() => {});
      return operation;
    };
  }
  return Object.freeze({
    runtime: Object.freeze(wrapped),
    isQuarantined: () => Boolean(blocked),
    getPersistenceError: () => blocked ? blocked.message : null,
    flush: () => tail
  });
}

module.exports = { createHandOfGodAuditBridge };
