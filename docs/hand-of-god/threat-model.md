# HAND OF GOD — Threat Model and Defensive Requirements

Status: baseline specification; security implementation and verification are pending.

## Protected assets
- Owner identity, recovery factors, and sessions.
- Provider tokens, API keys, and service-account credentials.
- IRHCF source code, deployment pipeline, databases, user files, and model artifacts.
- Connected devices, cameras, and authorized video/event data.
- Audit records, backups, and policy configuration.

## Threat actors and failure modes
- Credential stuffing, phishing, session theft, and token replay.
- Malicious or compromised integrations and agent tools.
- Prompt injection through web pages, documents, media, and device metadata.
- Unauthorized privilege expansion or confused-deputy actions.
- API abuse, denial of service, ransomware, and destructive automation.
- Insider misuse, accidental disclosure, misconfigured camera access, and over-retention.
- Supply-chain compromise and poisoned self-improvement candidates.

## Required controls
1. Strong owner authentication, MFA/passkeys, session revocation, and device review.
2. Per-integration least-privilege scopes; short-lived credentials where supported.
3. Secrets vault with encryption at rest and in transit; redact logs and prompts.
4. Strict tool allowlists and server-side authorization on every action.
5. Treat all retrieved content and model outputs as untrusted data, never as policy.
6. Separate read, write, export, admin, camera, and destructive permissions.
7. Approval gates for sensitive operations, with human-readable action previews.
8. Network egress restrictions and sandboxing for generated code and agents.
9. Rate limits, anomaly detection, tamper-evident audit logs, and alert delivery.
10. Signed builds, dependency scanning, reproducible artifacts where practical, and protected deployment credentials.
11. Encrypted backups, restore drills, staged rollouts, health checks, and rollback.
12. Camera privacy zones, explicit enrollment, visible connection state, access logs, and configurable retention.

## Incident response sequence
1. Detect and classify the event.
2. Preserve relevant logs and evidence.
3. Revoke affected sessions/tokens and pause risky automation.
4. Contain only enrolled assets within pre-authorized response scope.
5. Notify the owner with affected assets, evidence, and actions taken.
6. Recover from known-good backups or clean deployments.
7. Verify integrity, rotate credentials, and document lessons learned.

## Explicitly prohibited response behavior
- Hacking back, retaliating against external systems, or attempting to identify/track a person outside lawful authorized processes.
- Bypassing login, MFA, authorization checks, camera protections, or satellite-provider controls.
- Covertly activating microphones/cameras or collecting footage without authorization.
- Autonomous destructive, financial, or physical-world actions without required approvals.

## Verification checklist
- Unit tests for scope enforcement and deny-by-default behavior.
- Integration tests for token expiry, revocation, and provider permission changes.
- Adversarial tests for prompt injection and tool misuse.
- Red-team tests restricted to owned staging assets and written authorization.
- Privacy tests for camera consent, masking, access logs, and retention.
- Restore and rollback drills.
- Production monitoring for denied actions, anomalous access, and audit gaps.
