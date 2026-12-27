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

The authenticated `POST /api/capabilities/lifecycle` route now calls the autonomy policy before creating a lifecycle:

- The actor comes from the verified authentication middleware, never from request JSON.
- The resource is constrained to that actor's own IRHCF workspace and requested capability.
- The only granted scope is `candidate:build`; callers cannot add scopes.
- The request must include `confirmCandidateBuild: true`. Missing confirmation returns HTTP 428 and does not start a lifecycle.
- The approval is short-lived and bound to the exact build action, workspace resource, actor and scope.
- The route receives the application's zero-cost setting and emergency-stop setting. `IRHCF_AUTONOMY_EMERGENCY_STOP=true` denies new candidate builds.
- Candidate builds are explicitly constrained to unpublished artifacts. The route does not authorize deployment, merge, publication, production writes, credential changes or paid usage.
- The lifecycle GET route remains owner-scoped.

Example request body:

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
7. Record append-only audit events; never log tokens, passwords, cookies or raw secrets.
8. Verify resulting state independently; stop if verification fails.
9. Honor emergency stop and revoke affected credentials on suspected compromise.

## Autonomy boundaries

Self-improvement may create proposals and isolated candidates automatically only when its separate worker configuration, provider and sandbox gates permit it. It must not merge, deploy, alter production configuration, change credentials, spend money or expand its own permissions without relevant human approval. A candidate is not a release. The background proposal worker is not represented as being covered by the new HTTP route gate; it retains its own opt-in and cost/sandbox guards and needs a separate owner-approval integration before broader autonomy is enabled.

## Network and vision

Private networking, offline/local execution and authenticated device integrations are valid capabilities. They do not grant access to third-party networks or cameras. Live camera feeds require the camera owner's explicit grant; public satellite imagery requires a verified source and license.

## Implementation status

The pure policy decision function and its first production route integration are implemented with focused tests. This is not system-wide enforcement: every connector, worker, route and external-action path still requires an inventory, integration and negative/positive tests before claiming global protection. The capability lifecycle's own adapters also remain fail-closed when research, local AI or sandbox services are unavailable.
