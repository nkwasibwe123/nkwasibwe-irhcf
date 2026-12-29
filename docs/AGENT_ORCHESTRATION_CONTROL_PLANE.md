# Agent Orchestration Control Plane

This module is a guarded orchestration facade over the existing PostgreSQL-backed TaskEngine. It does not create a second queue or execute code itself.

## Responsibilities
- Require a verified user ID supplied by the authenticated server boundary.
- Ask an injected planner for a bounded multi-agent plan and validate every step.
- Apply a policy decision before persistence.
- Store the normalized plan in TaskEngine metadata so the durable task record is the source of truth.
- Emit audit events for accepted and rejected requests.
- Enforce owner-scoped task reads.
- Reject production deployment, Owner changes, credential rotation, billing changes, public publishing, destructive data operations, admin grants and security-policy changes until a separate explicit approval workflow exists.

## Integration contract
Construct with the existing TaskEngine, a planner adapter, a policy adapter and an audit adapter. Mount it only behind the existing authentication middleware. Never accept userId from request JSON; pass the verified identity from the authentication context.

The facade intentionally does not deploy, publish, mutate Owner identity, change credentials, or bypass the existing task verifier. Task execution remains delegated to TaskEngine and its configured executor/verifier/repairer.

## Limitations
- The fingerprint is stored as orchestration metadata; it is not a database-enforced idempotency constraint. Callers must not treat it as exactly-once delivery.
- Sensitive operations are rejected until an explicit approval service is wired in.
- This module does not claim production integration merely because its unit tests pass.
