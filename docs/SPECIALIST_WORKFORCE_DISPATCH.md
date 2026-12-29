# Specialist Workforce Dispatch

This module connects the existing HAND OF GOD specialist workforce catalog to the PostgreSQL-backed TaskEngine.

## Flow
1. Require a verified user identity from the authenticated server boundary.
2. Apply the injected dispatch policy.
3. Validate every specialist, role, capability, availability and capacity before writing.
4. Persist one durable TaskEngine record containing the bounded specialist plan.
5. Emit an audit event with the task and dispatch identifiers.

## Safety boundaries
- The dispatcher does not execute agents or enable external side effects.
- The workforce catalog is an in-process planning registry; it is not a durable assignment ledger.
- Dispatch metadata records intended specialists, not proof that work was performed.
- Existing TaskEngine executor, verifier, repairer and sandbox remain authoritative.
- Sensitive operations still require their separate approval workflow.
- Mount only behind authentication; never accept userId from request JSON.

## Integration
Construct with the existing TaskEngine, createWorkforceRegistry() instance, policy adapter and audit adapter. The returned dispatch() method creates one durable task, avoiding partial creation of one queue record per specialist. The specialist plan is metadata for the existing task orchestrator to consume in a separately reviewed integration.
