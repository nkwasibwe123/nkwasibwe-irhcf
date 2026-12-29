# Continuous autonomous operation contract

## Objective
Nkwasibwe IRHCF must continue approved work independently of the owner's phone session. The phone is a remote client. It is not the scheduler, database, worker host, or network backbone.

## Agent roles
- Discovery scout: finds candidate technologies and official sources across assigned domains.
- Source verifier: checks source identity, provenance, dates, primary evidence, and availability.
- Domain specialist: evaluates technical relevance and state of the art.
- Security and privacy reviewer: identifies abuse, attack surface, data protection, and supply-chain risks.
- Cost and licence reviewer: checks zero-spend policy, licence, terms, and operational requirements.
- Research synthesizer: combines specialist findings, removes duplicates, and identifies gaps.
- Architecture planner: turns accepted findings into bounded designs and acceptance criteria.
- Builder: creates changes in an isolated branch or workspace, never directly in production.
- Test and red-team agent: runs unit, integration, regression, dependency, and security tests.
- Release verifier: checks staged deployment, health, metrics, rollback readiness, and evidence.
- Auditor: preserves decision history, evidence links, costs, and outcomes.

Agents are logical roles. They may be implemented as separate workers or as role-constrained jobs; the system must not claim a team is running unless worker heartbeats and completed jobs prove it.

## Scheduling and resilience
- Use a durable queue and persistent database state; do not rely on in-memory timers for critical work.
- Schedule discovery by domain and source, with bounded concurrency and source-specific rate limits.
- Use idempotency keys so retries do not create duplicate research records or builds.
- Persist each stage before dispatching the next stage.
- Use exponential backoff with jitter, maximum attempts, dead-letter handling, and operator-visible failure reasons.
- Store checkpoints and resume unfinished work after process restart.
- Enforce per-job CPU, memory, wall-clock, network-egress, and storage limits.
- When no approved zero-cost provider or compute is available, pause safely and report the blocker rather than silently spending money.
- Keep a durable heartbeat and worker lease so the system can distinguish active, stale, sleeping, and failed workers.

## Phone-off acceptance test
A release claiming phone-off autonomy must pass an end-to-end test:
1. Turn off or disconnect the owner's phone and all client sessions.
2. Submit a scheduled task before disconnecting or trigger it from the server scheduler.
3. Verify the server worker claims the task using a durable lease.
4. Verify research evidence and stage transitions are committed to persistent storage.
5. Verify specialist review jobs are dispatched and completed.
6. Verify an isolated candidate build runs with network egress denied by default.
7. Verify tests, artefact metadata, logs, and final report are persisted.
8. Restart the worker process and verify unfinished jobs resume without duplicate side effects.
9. Reconnect the phone and verify the report is available.
10. Record timestamps, worker IDs, task IDs, test results, and infrastructure cost evidence.

## Deployment gates
- Documentation and research records may be published automatically when source and licence rules pass.
- Code changes require tests and security scans.
- Production deployment, public network exposure, changes to payment or credential systems, destructive operations, and privileged device control require explicit owner authorization.
- Failed health checks trigger rollback; never infer success from a process-start message alone.
- A free-tier service that sleeps cannot be advertised as always-on. The autonomy claim remains blocked until an always-on worker host is verified.

## Operational report
Every cycle reports:
- domains scanned and sources checked;
- new, duplicate, rejected, and unverified findings;
- specialist review outcomes and confidence;
- capability gaps and proposed work;
- builds, test results, vulnerabilities, and rollbacks;
- worker uptime, queue age, retries, and failures;
- upstream availability and cache performance;
- spend, quota use, and zero-cost gate status;
- items blocked on owner approval or physical infrastructure.
