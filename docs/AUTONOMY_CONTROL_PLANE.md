# Authorized Autonomy Control Plane

## Purpose

This policy boundary lets IRHCF agents plan, build, inspect and operate resources while preserving owner consent, least privilege, cost limits and a reliable emergency stop.

## Non-negotiable rules

- Unknown actions are denied by default; only explicitly allowlisted actions can proceed.
- Adapter availability is not proof of authorization.
- External account, camera and write operations require resource-owner authorization and granted scopes.
- Writes and candidate builds require a current approval bound to the exact action, resource, actor and scopes.
- Satellite/geospatial data requires a verified source and license/terms.
- Paid execution is blocked in zero-cost mode and must fit a separately approved spending budget.
- Emergency stop denies every request before adapter execution.
- No exploits, credential theft, unauthorized password resets, stealth surveillance, paywall bypass or privilege escalation.

## Enforced integration

The policy is enforced at three software-build entry points:

1. General Chat project handoff before a software project is inserted into the persistent task queue.
2. Authenticated `POST /api/tasks` before a software task is inserted into the persistent task queue.
3. Authenticated `POST /api/capabilities/lifecycle` before a capability lifecycle is created.

For General Chat and task API intake:

- The actor comes from verified authentication middleware, never from request JSON.
- Software project classification is derived server-side; non-software tasks are not forced through the software-candidate gate.
- The only scope granted is `candidate:build` inside the authenticated user's own IRHCF workspace.
- The server creates a short-lived approval bound to the exact candidate-build action, owner, workspace resource and scope.
- The policy control ID, action, resource, project type and scope are stored in task metadata for traceability.
- If the emergency stop is active or the executor is unavailable, the task is not queued.
- Immediately before background execution, the worker revalidates the persisted control ID, owner, exact workspace resource, action and scope. If the emergency stop is activated after queueing, the task is paused in `WAITING_FOR_USER` without invoking the executor or retrying automatically.
- Submitting a software build task authorizes an unpublished candidate only. It does not authorize deployment, merge, publication, production writes, credential changes or paid usage.

For the capability lifecycle API:

- The actor comes from verified authentication middleware, never from request JSON.
- The request must include `confirmCandidateBuild: true`. Missing confirmation returns HTTP 428 and does not start a lifecycle.
- The route receives the application's zero-cost setting and emergency-stop setting.
- `IRHCF_AUTONOMY_EMERGENCY_STOP=true` denies new candidate builds.
- The lifecycle GET route remains owner-scoped.

Example lifecycle request body:

```json
{
  "capability": "safe_feature",
  "goal": "Build and test a safe isolated capability",
  "confirmCandidateBuild": true
}
```

This confirmation authorizes only the candidate build described by that request. It is not a deployment approval.

## Execution lifecycle

1. Authenticate the user and identify the resource owner.
2. Resolve the adapter from the registered integration catalog; never accept arbitrary executable code or arbitrary URLs as an adapter.
3. Resolve granted scopes from the provider authorization record, not from user-supplied request fields.
4. Evaluate the request using the policy module.
5. For writes, obtain short-lived approval bound to the exact operation and resource.
6. Execute in a sandbox or provider API with timeouts, resource limits and idempotency.
7. Record the policy control ID and outcome in task/lifecycle metadata; never log tokens, passwords, cookies or raw secrets.
8. Verify resulting state independently; stop if verification fails.
9. Honor emergency stop and revoke affected credentials on suspected compromise.

## Autonomy boundaries

Self-improvement may create proposals and isolated candidates automatically only when its separate worker configuration, provider and sandbox gates permit it. It must not merge, deploy, alter production configuration, change credentials, spend money or expand its own permissions without relevant human approval. A candidate is not a release. The background proposal worker also requires a separate, explicit owner approval recorded through `POST /api/self-improvement/proposals/:id/approve-build`. The approval is persisted in `build_approval`, scoped to the proposal owner's workspace and exact candidate-build action, and expires after one hour. The worker selects only approved proposals and revalidates owner, resource, action, scope and expiry before starting or resuming a lifecycle. The emergency stop prevents new starts and resumes; the lifecycle coordinator also checks it before each subsequent adapter stage. An adapter call already in progress is not forcibly terminated, so provider/runner timeouts remain necessary. The worker's independent provider, sandbox and cost guards still apply; an approval does not override them.

## Network and vision

Private networking, offline/local execution and authenticated device integrations are valid capabilities. They do not grant access to third-party networks or cameras. Live camera feeds require the camera owner's explicit grant; public satellite imagery requires a verified source and license.

## Implementation status

The pure policy decision function, General Chat/task intake gates, capability lifecycle gate, and self-improvement proposal-build approval flow are implemented with focused allow/deny tests. This is not system-wide enforcement: every remaining connector, worker, route and external-action path still requires an inventory, integration and negative/positive tests before claiming global protection. The capability lifecycle's own adapters remain fail-closed when research, local AI or sandbox services are unavailable.
