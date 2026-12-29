"use strict";

/**
 * Bridges task activation to the PostgreSQL owner-consent repository.
 * Grants must be issued by the authenticated owner for the exact task target.
 */
function createTaskActivationConsentAdapter(options = {}) {
  const repository = options.consentRepository;
  if (!repository || typeof repository.listGrants !== "function" || typeof repository.authorize !== "function") {
    throw new TypeError("A PostgreSQL consent repository is required");
  }
  const resource = options.resource || "hand_of_god_task";
  const action = "run_authorized_test";
  const scope = options.scope || "selected_project";
  return async function authorizeActivation({ actorId, taskId } = {}) {
    if (typeof actorId !== "string" || !actorId.trim() || typeof taskId !== "string" || !taskId.trim()) {
      throw new TypeError("Authenticated actor and exact task ID are required");
    }
    const grants = await repository.listGrants();
    const candidates = grants
      .filter(grant => grant && grant.state === "active" &&
        grant.requester_id === actorId &&
        grant.resource === resource &&
        Array.isArray(grant.actions) && grant.actions.includes(action) &&
        Array.isArray(grant.scopes) && grant.scopes.includes(scope) &&
        Array.isArray(grant.target_ids) && grant.target_ids.includes(taskId))
      .sort((a,b) => new Date(a.expires_at).getTime() - new Date(b.expires_at).getTime());
    for (const grant of candidates) {
      const decision = await repository.authorize({
        grantId: grant.grant_id,
        requesterId: actorId,
        resource,
        action,
        scope,
        targetId: taskId
      });
      if (decision?.allowed === true && decision.grantId === grant.grant_id) {
        return Object.freeze({ allowed: true, grantId: grant.grant_id, expiresAt: decision.expiresAt });
      }
    }
    return Object.freeze({ allowed: false, reason: "no_active_exact_task_consent" });
  };
}

module.exports = { createTaskActivationConsentAdapter };
