"use strict";

function summarizeWorkerHealth(supervisorState) {
  const workers = Array.isArray(supervisorState?.workers) ? supervisorState.workers : [];
  const byName = new Map(workers.map(worker => [String(worker.name || ""), worker]));
  const taskEngine = byName.get("task-engine");
  const supervisorRunning = supervisorState?.running === true;
  const taskEngineRunning = taskEngine?.workerState?.running === true;
  const stoppedWorkers = workers
    .filter(worker => worker?.workerState && worker.workerState.running !== true)
    .map(worker => ({
      name: String(worker.name || "unknown"),
      failures: Math.max(0, Number(worker.failures) || 0),
      restarts: Math.max(0, Number(worker.restarts) || 0),
      hasError: Boolean(worker.lastError)
    }));
  const unknownWorkers = workers
    .filter(worker => !worker?.workerState)
    .map(worker => String(worker.name || "unknown"));

  return {
    status: supervisorRunning && stoppedWorkers.length === 0 && unknownWorkers.length === 0
      ? "healthy"
      : "degraded",
    ready: supervisorRunning && taskEngineRunning,
    supervisorRunning,
    registered: workers.length,
    running: workers.filter(worker => worker?.workerState?.running === true).length,
    stopped: stoppedWorkers,
    unknown: unknownWorkers,
    lastCheckAt: supervisorState?.lastCheckAt || null
  };
}

module.exports = { summarizeWorkerHealth };
