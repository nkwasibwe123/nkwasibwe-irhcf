# Nkwasibwe IRHCF — Sovereign Autonomy Blueprint

## Mission

Build a reliable, multilingual, local-first AI and software platform that can research, plan, implement, test, monitor and improve capabilities under explicit ownership, security, privacy and spending controls.

"Hand of God" is the product vision/name, not a claim of omnipotence. No software can guarantee perfect uptime, universal access, zero vulnerabilities or control of every system.

## Autonomy lifecycle

1. Observe: collect authenticated service health, task outcomes and security events.
2. Diagnose: group failures, identify evidence and distinguish model/provider failure from product defects.
3. Plan: create a versioned proposal with scope, impact, rollback and measurable acceptance tests.
4. Build: create an isolated candidate in a disposable sandbox with no production secrets or host mounts.
5. Verify: run unit, integration, regression, dependency, static-security and permission tests.
6. Review: publish a candidate and evidence; require owner approval for production-impacting changes.
7. Release: use reviewed pull requests and staged deployment, then verify health and rollback if necessary.
8. Learn: record outcomes and update tests/knowledge without silently changing its own security policy.

The repository already has task orchestration, failure scanning, capability lifecycle, sandbox adapters, candidate generation and worker supervision. They are separate components; the whole autonomous build loop is not currently active.

## Current implementation in this foundation

- `backend/core/autonomy-governance.js`: central owner-scoped authorization policy, explicit denial classification, zero-cost build readiness checks, capability matrix and basic threat-event detection.
- `backend/routes/sovereign-routes.js`: authenticated `GET /api/sovereign/status` capability/readiness endpoint.
- `backend/core/security-monitor.js`: PostgreSQL-backed authentication-failure events and threshold alerts. Source/account identifiers are HMAC-hashed before storage; raw email/IP values are not persisted. Login failure events are wired into the server.
- `backend/core/private-mesh-identity.js` and `backend/core/private-mesh-store.js`: Ed25519 challenge-response enrollment, PostgreSQL owner-scoped node registry, one-time challenge consumption, scoped peer checks and revocation. New routes allow authenticated owners to enroll/list/revoke nodes; newly enrolled nodes receive only `health_read` scope.
- A real PostgreSQL CI integration test covers enrollment, owner isolation, replay rejection and revocation.
- The API reports missing infrastructure as unavailable instead of pretending it is connected.
- Current detection covers repeated login failures (brute-force/credential-stuffing signals). Alerts can be reviewed/acknowledged through owner-admin-only endpoints after configuring `IRHCF_SECURITY_ADMIN_USER_IDS`. Event source/account identifiers are HMAC-hashed; old event hashes are retained for 30 days and resolved/acknowledged alerts for 180 days. Push/SMS/email alert delivery, permission-denial instrumentation and integrity-monitor integrations still need to be completed.
- CI includes focused governance and route tests.

## Connected GitHub and Render controls\n\nThe authenticated API supports:\n- `POST /api/sovereign/connections/github` or `/render` to verify and store a provider token; body fields are `token` and an allowlisted `scopes` array.\n- `GET /api/sovereign/connections` to list safe connection metadata, and `DELETE /api/sovereign/connections/:platform` to revoke and erase the stored encrypted credential.\n- `GET /api/sovereign/connections/:platform/resources` to list repositories/services visible to the token.\n- `POST /api/sovereign/connections/:platform/actions` to request a scoped read or approved write. GitHub supports repository/workflow reads, branch creation and draft PR creation. Render supports service/deploy reads and a deploy trigger.\n\nCredentials are encrypted with AES-256-GCM using `IRHCF_CREDENTIALS_KEY`; never put provider tokens in logs or client-side source. Only request the minimum scopes. Remote branch creation, PR creation and deploy triggers first return HTTP 428 with an approval summary; the user must explicitly confirm. Write operations require an `Idempotency-Key`; repeated keys cannot silently repeat a provider action. The app does not read provider secrets/environment variables, merge PRs, delete repositories/services, bypass provider permissions or take over unrelated accounts.\n\nThese adapters are tested with mocked provider responses. A live GitHub/Render connection and live deploy have not been exercised in production.\n\n## Security alert administration\n\nConfigure `IRHCF_SECURITY_ADMIN_USER_IDS` as a comma-separated allowlist of numeric IRHCF account IDs. Only those accounts can use `GET /api/sovereign/security/alerts` and `PATCH /api/sovereign/security/alerts/:id` to review and acknowledge/resolve stored alerts. If the allowlist or monitor is unavailable, the routes fail closed.\n\n## Permission model for connected systems

Every controllable target must be registered and have verified ownership or a documented delegated administrator. Every grant is resource-specific, least-privilege, expiring and revocable. Sensitive operations require fresh approval and an immutable audit event. No global master credential, hidden backdoor, credential theft, authentication bypass or unapproved remote access is part of the design.

- Service/repository: scoped read, analysis, backup, deploy or configuration.
- Devices/network nodes: only enrolled devices owned or administered by the account, with explicit action scopes.
- Cameras: only owner-verified cameras, with explicit live-view consent, access logs and retention limits. No covert access to third-party CCTV.
- Satellite: only licensed imagery/data APIs. Satellite imagery is not universal live CCTV and is not a substitute for access to private cameras.

## Network independence

IRHCF can add offline-first local operation and a private mesh among enrolled, owner-controlled nodes. It cannot create global internet access from software alone. Global connectivity still requires physical links, spectrum rights, equipment, power and licensed upstream transit. Satellite connectivity likewise requires a lawful provider and terminal.

## Spending policy

- AI/API monthly budget currently remains 0 RWF.
- No paid model, sandbox, cloud, SMS, satellite, camera or transfer service may be enabled merely because a credential exists.
- A zero-cost candidate build is only ready when the local model, isolated sandbox, lifecycle and zero-cost status are actually verified.
- Production mutation, automatic deployment and changes to security policy remain disabled; human promotion is required.
- A provider's free tier must be verified, metered and hard-stopped before it can be treated as zero-cost.

## Present blockers

The current deployment does not yet demonstrate:
- a verified zero-cost isolated build sandbox,
- a healthy local model accessible to the deployed backend,
- live defensive-security event ingestion and alert delivery,
- an enrolled private mesh network,
- owner-verified camera connectors,
- licensed satellite data connectors,
- full end-to-end tests for all of the above.

The new status endpoint exposes these as blocked/unconfigured. It does not turn them on.

## Required next engineering phases

1. Complete the security-event pipeline with token-abuse/permission-denial instrumentation, owner-only alert review, notification delivery and incident response.
2. Owner/device enrollment with challenge-based proof, scoped grants, revocation and audit.
3. Implement mutual TLS, key rotation, relay discovery, offline sync and actual node transport around the enrolled Ed25519 identities. The current node registry is identity/control-plane only; it does not yet route network traffic.
4. Zero-cost local build/test runner for Termux and/or verified free CI; no cloud spend without explicit budget.
5. Repository candidate builder, signed artifacts, SBOM, vulnerability scanning, regression gates and owner-approved release.
6. Camera connectors (ONVIF/RTSP) for verified owner devices, privacy indicators and retention controls.
7. Licensed satellite provider adapters with source, timestamp, resolution and usage terms shown.
8. Multi-region backups, restore drills, health checks, queue recovery, idempotency and disaster-recovery exercises.

## Verification rule

A capability is "ready" only after a live integration test with evidence, not because code or a configuration flag exists. Every phase must have tests, observed runtime evidence, documented limitations and a rollback path.
