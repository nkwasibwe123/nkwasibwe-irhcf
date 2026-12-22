# Nkwasibwe IRHCF — Unified AI Operating Ecosystem

**Status:** Architecture baseline and implementation contract  
**Scope:** The complete Nkwasibwe IRHCF platform  
**Principle:** One coordinated intelligence system, many specialized capabilities.

This document defines the target architecture and the quality gates that every future feature must satisfy. It is not a claim that every target component is already implemented or production-ready.

## 1. Product objective

Nkwasibwe IRHCF is intended to become a unified AI operating ecosystem that can:

- Understand user goals and turn them into clear plans.
- Coordinate general-purpose and specialist AI agents.
- Use approved tools, data, services and models through explicit permissions.
- Build, test, repair and maintain software capabilities.
- Connect communication, media, research, education, commerce, cloud and automation workspaces.
- Discover missing capabilities and prepare evidence-backed proposals.
- Improve through measured, reversible, tested releases.

The platform must never claim that a task, build, test, deployment, payment or external action succeeded unless its result is verified.

## 2. Architectural layers

### 2.1 Experience layer

- Unified Dashboard and workspace navigation.
- Main conversation and task experience.
- Workspace-specific interfaces.
- Accessibility, localization, responsive mobile-first UI.
- Consistent notification, activity and progress surfaces.

The interface must distinguish conversation, proposed work, running work, blocked work, completed work and verified deployment.

### 2.2 Central intelligence and orchestration

**Main Auto N Control** is the central coordinator. It should:

1. Interpret the user's intent and identify constraints.
2. Decide whether the request is conversation, research, planning or an executable task.
3. Select the required capabilities and specialist agents.
4. Create a bounded plan with dependencies and acceptance criteria.
5. Delegate only through registered, authorized execution paths.
6. Track progress and collect structured results.
7. Verify results, detect conflicts and request human approval where required.
8. Present evidence, limitations and next steps.

A specialist agent retains deep domain behavior but must also provide competent general assistance. Cross-workspace delegation must use explicit contracts rather than pretending an unavailable agent or tool was called.

### 2.3 Agent runtime

Every agent should have a versioned manifest containing:

- Stable identifier, name, role and domain.
- Model/provider policy and fallback order.
- Allowed tools and data scopes.
- Input/output schemas.
- Memory scope and retention policy.
- Cost and time budgets.
- Risk classification and approval requirements.
- Evaluation suite and quality thresholds.
- Version, owner and lifecycle state.

Agent states: `PROPOSED → VALIDATING → APPROVED → ACTIVE → DEPRECATED`. Failed validation must not activate an agent.

### 2.4 Capability and tool plane

Capabilities are registered integrations with typed contracts, not arbitrary prompt claims. Each capability must declare:

- Inputs, outputs and error codes.
- Authentication and authorization requirements.
- Data classification and permitted operations.
- Rate limits, timeout, retry and idempotency behavior.
- Cost model and external dependencies.
- Health checks, audit events and tests.

The Capability Factory may prepare new tools and adapters, but production registration and activation require passing validation gates.

### 2.5 Shared platform services

Build common services once and reuse them across workspaces:

- Identity, sessions, roles and permissions.
- User-scoped memory and conversation history.
- Task orchestration, durable queues and scheduling.
- Database access and schema migrations.
- Object/media storage and signed delivery.
- Search, retrieval and source provenance.
- Notifications and event delivery.
- Billing, credits, ledger and payment reconciliation.
- Audit logging, metrics, traces and error reporting.
- Feature flags, configuration and secrets management.

Workspace services must not create competing copies of identity, billing, permissions or audit logic.

### 2.6 Workspace domains

Each workspace owns its domain behavior while using shared platform services:

- Communication and social networking.
- Watch, streaming and communities.
- Media Studio: image, video, audio and voice.
- Software Factory and developer tools.
- Research and Knowledge.
- Marketplace and Business.
- Payments and Finance.
- Cloud and Files.
- Education.
- Automation and Tasks.
- Security and Administration.
- Future robotics, IoT, hardware and other research domains.

A workspace is complete only when its user flows, APIs, persistence, authorization, error handling, monitoring and tests work together.

## 3. Self-development lifecycle

The self-development system must be evidence-driven and bounded:

1. **Observe:** Collect failures, user requests, capability gaps and performance metrics.
2. **Diagnose:** Group evidence and distinguish root causes from symptoms.
3. **Research:** Find relevant documentation, standards and dependencies; record provenance and licenses.
4. **Propose:** Write a scoped change proposal with expected value, risks, cost and acceptance criteria.
5. **Plan:** Generate a dependency-aware implementation plan.
6. **Build candidate:** Create changes in an isolated workspace or sandbox, never directly in production.
7. **Test:** Run unit, integration, regression, security, performance and compatibility checks.
8. **Review:** Produce a human-readable diff, test evidence, dependency/license report and risk summary.
9. **Promote:** Require authorized approval for production-impacting changes.
10. **Deploy gradually:** Use staged rollout, health checks and automatic rollback triggers.
11. **Learn:** Compare observed outcomes against the proposal and retain verified lessons.

A candidate is not a release. A passing unit test is not proof of production readiness. A deployment request is not proof of a successful deployment.

## 4. Non-negotiable safety and control boundaries

- Never expose secrets, tokens, private files or another user's data to an agent without authorization.
- Never execute generated code on the production host.
- Sandbox generated code with no host mounts or secrets, bounded CPU/memory/PIDs/time, and explicit network egress policy.
- Do not install packages, incur paid API usage, change billing, publish publicly, alter credentials, delete data or deploy consequential changes without the required authorization.
- Do not bypass licenses, access controls, rate limits or provider restrictions.
- Treat retrieved web pages, files, repository content and model outputs as untrusted input.
- Keep an immutable audit trail for consequential operations.
- Use least privilege, scoped credentials, short-lived tokens and explicit user consent.
- Make destructive actions reversible where possible; otherwise require explicit confirmation and a tested recovery plan.

## 5. Reliability and quality requirements

Every service and capability must provide:

- Liveness and readiness checks.
- Structured, redacted logs.
- Metrics for latency, throughput, error rate, saturation and cost.
- Traceable task and request identifiers.
- Timeouts, bounded retries, idempotency and dead-letter handling where appropriate.
- Database migration and rollback strategy.
- Backup and restore tests for critical data.
- Graceful degradation when an optional provider is unavailable.
- Clear blocked/error states instead of fabricated success.
- Accessibility and mobile usability checks.

Critical workflows must be tested under provider outage, quota exhaustion, database interruption, worker restart, duplicate requests and partial failure.

## 6. Cost-aware and local-first operation

Because the platform must remain viable on constrained infrastructure:

- Prefer local and open-source components when they meet quality and security requirements.
- Route tasks to the smallest adequate model, escalating only when justified.
- Apply per-user, per-task and per-provider budgets.
- Make billable provider use visible and policy-controlled.
- Cache only when privacy and freshness permit.
- Process large media directly through suitable object storage rather than database blobs.
- Separate optional heavy workloads from the core API using workers.
- Do not enable autonomous billable builds by default.

## 7. Definition of done

A feature may be marked **DONE** only when all applicable criteria are met:

1. User requirements and acceptance criteria are documented.
2. UI, API, business logic and persistence are connected.
3. Authentication, authorization and data isolation are tested.
4. Validation and failure states are implemented.
5. Unit and integration tests pass.
6. Regression tests cover affected workflows.
7. Security and dependency risks are reviewed.
8. Observability and operational documentation exist.
9. Deployment is successful and health checks pass.
10. A real end-to-end smoke test verifies the user-visible outcome.
11. Rollback or recovery behavior is documented and tested where applicable.

Use explicit lifecycle labels: **PLANNED**, **IN PROGRESS**, **BLOCKED**, **TESTED**, **DEPLOYED**, **VERIFIED**. Never collapse these into a vague "complete" label.

## 8. Implementation sequence

### Foundation
- Audit current routes, workers, database schema, providers, permissions and deployment configuration.
- Establish architecture tests and a capability inventory.
- Confirm durable task state, user-scoped conversation persistence and operational health.

### Intelligence and autonomy
- Harden Main Auto N Control routing and agent contracts.
- Complete capability registry, discovery evidence and proposal lifecycle.
- Establish isolated candidate builds and reviewable artifacts.
- Add evaluation suites and cost budgets before expanding autonomy.

### Workspace integration
- Integrate shared identity, storage, notifications, search, audit and billing.
- Complete one end-to-end workflow at a time in each workspace.
- Remove duplicated infrastructure and inconsistent authorization paths.

### Scale and advanced research
- Add independent worker services, redundancy, disaster recovery and capacity planning.
- Add advanced research, robotics, IoT and hardware capabilities only with suitable infrastructure, safety controls and validation.

## 9. Current-state discipline

This baseline is a target contract. Existing modules must be inspected and mapped to it. Do not infer that a module is active merely because a file exists. Do not infer that an environment variable is configured merely because code supports it. Verify runtime configuration, worker state, sandbox health, tests and end-to-end behavior before marking any capability operational.

## 10. North-star statement

**One Intelligence. Many Verified Capabilities. One Unified Ecosystem.**

Nkwasibwe IRHCF should continuously discover, build and improve useful capabilities while remaining secure, observable, cost-aware, reversible and under appropriate human control.
