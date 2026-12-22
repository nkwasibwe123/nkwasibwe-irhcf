"use strict";

/**
 * Executable project lifecycle coordinator.
 *
 * Each phase is delegated to an injected handler. A durable "running"
 * checkpoint must succeed before a handler starts. If persisting a completed
 * phase fails after its handler ran, the outcome is unknown and the runner
 * stops rather than falsely reporting failure or replaying side effects.
 */

const TERMINAL_PHASES = new Set(["DELIVER"]);
const APPROVAL_PHASES = new Set(["DEPLOY"]);

function normalizePhase(phase) {
  return String(phase || "").trim().toUpperCase();
}

function validatePlan(plan) {
  if (!plan || typeof plan !== "object" || !Array.isArray(plan.phases) || !plan.phases.length) {
    throw new TypeError("A project plan with phases is required.");
  }
  const seen = new Set();
  for (const item of plan.phases) {
    const phase = normalizePhase(item && item.phase);
    if (!phase || seen.has(phase)) throw new Error("Project plan contains a missing or duplicate phase.");
    seen.add(phase);
  }
  return plan.phases.map((item, index) => ({
    ...item,
    phase: normalizePhase(item.phase),
    order: Number.isFinite(item.order) ? item.order : index + 1
  })).sort((a, b) => a.order - b.order);
}

function createProjectLifecycleRunner({ handlers = {}, checkpoint = async () => {}, authorize = async () => false } = {}) {
  return async function runProjectLifecycle({ plan, context = {}, startAtPhase = null } = {}) {
    const phases = validatePlan(plan);
    const startPhase = startAtPhase ? normalizePhase(startAtPhase) : null;
    if (startPhase && !phases.some((item) => item.phase === startPhase)) {
      throw new Error("Requested start phase is not present in the project plan.");
    }

    const results = [];
    let started = !startPhase;

    for (const item of phases) {
      if (!started && item.phase === startPhase) started = true;
      if (!started) continue;

      const handler = handlers[item.phase];
      const startedAt = new Date().toISOString();
      const base = { projectId: plan.projectId || null, phase: item.phase, order: item.order, startedAt };

      // Never start work unless the intent to run it is durably checkpointed.
      try {
        await checkpoint({ ...base, status: "running" });
      } catch (error) {
        const blocked = {
          phase: item.phase,
          status: "blocked",
          reason: "Could not persist the running checkpoint; phase handler was not started.",
          checkpointError: String(error && error.message || error)
        };
        results.push(blocked);
        return { status: "checkpoint_failed", results, completedPhases: results.filter((r) => r.status === "complete").length };
      }

      if (APPROVAL_PHASES.has(item.phase)) {
        let allowed = false;
        try {
          allowed = await authorize({ plan, phase: item.phase, context });
        } catch (error) {
          allowed = false;
        }
        if (allowed !== true) {
          const paused = {
            phase: item.phase,
            status: "waiting_for_user",
            reason: "Explicit authorization is required before an external or irreversible action."
          };
          results.push(paused);
          try {
            await checkpoint({ projectId: plan.projectId || null, ...paused, order: item.order });
          } catch (error) {
            return {
              status: "checkpoint_failed",
              results,
              completedPhases: results.filter((r) => r.status === "complete").length,
              checkpointError: String(error && error.message || error)
            };
          }
          return { status: "waiting_for_user", results, completedPhases: results.filter((r) => r.status === "complete").length };
        }
      }

      if (typeof handler !== "function") {
        const blocked = {
          phase: item.phase,
          status: "blocked",
          reason: "No execution handler is configured for this phase."
        };
        results.push(blocked);
        try {
          await checkpoint({ projectId: plan.projectId || null, ...blocked, order: item.order });
        } catch (error) {
          return { status: "checkpoint_failed", results, checkpointError: String(error && error.message || error) };
        }
        return { status: "blocked", results, completedPhases: results.filter((r) => r.status === "complete").length };
      }

      let output;
      try {
        output = await handler({ plan, phase: item.phase, context, previousResults: results.slice() });
        if (output && output.success === false) {
          throw new Error(output.error || item.phase + " phase reported failure.");
        }
      } catch (error) {
        const failure = {
          phase: item.phase,
          status: "failed",
          error: String(error && error.message || error),
          startedAt,
          failedAt: new Date().toISOString()
        };
        results.push(failure);
        try {
          await checkpoint({ projectId: plan.projectId || null, ...failure, order: item.order });
        } catch (checkpointError) {
          failure.checkpointPersisted = false;
          failure.checkpointError = String(checkpointError && checkpointError.message || checkpointError);
        }
        return { status: "failed", results, completedPhases: results.filter((r) => r.status === "complete").length };
      }

      const result = {
        phase: item.phase,
        status: "complete",
        output: output === undefined ? null : output,
        startedAt,
        completedAt: new Date().toISOString()
      };
      try {
        await checkpoint({ projectId: plan.projectId || null, ...result, order: item.order });
      } catch (error) {
        // The handler already ran. Its effects may exist, so do not label it
        // failed and do not continue/replay it without reconciliation.
        const unknown = {
          phase: item.phase,
          status: "outcome_unknown",
          reason: "Phase handler completed but its completion checkpoint could not be persisted; reconcile before retrying.",
          checkpointError: String(error && error.message || error),
          startedAt,
          observedCompletedAt: result.completedAt
        };
        results.push(unknown);
        return {
          status: "reconciliation_required",
          results,
          completedPhases: results.filter((r) => r.status === "complete").length
        };
      }

      results.push(result);
      if (TERMINAL_PHASES.has(item.phase)) {
        return { status: "complete", results, completedPhases: results.length };
      }
    }

    return {
      status: "complete",
      results,
      completedPhases: results.filter((r) => r.status === "complete").length
    };
  };
}

module.exports = { createProjectLifecycleRunner, validatePlan };
