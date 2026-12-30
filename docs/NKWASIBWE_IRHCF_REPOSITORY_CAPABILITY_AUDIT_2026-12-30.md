# Nkwasibwe IRHCF — Repository Capability Audit

**Audit date:** 2026-12-30  
**Audited revision:** `390893557074730ad9579bd246ad3e9225160a97`  
**Scope:** repository structure and selected source/documentation files on the master-architecture feature branch.  
**Important:** this is a source-level inventory, not a live production penetration test or proof that provider-backed features work.

## 1. Audit method and evidence limits

The audit inspected the repository tree, the existing implementation-status and roadmap documents, package scripts, the backend entry point, selected agent/capability/search modules, the N-Internet UI, and feature research/architecture records.

A source file, UI screen, adapter, test, workflow, or research document proves only that an implementation artefact exists. It does not by itself prove successful end-to-end behavior, production configuration, provider access, quota, deployment health, or safe operation.

No paid provider, billable sandbox, hosting resource, deployment, or production change was initiated as part of this audit.

## 2. Current repository foundation

The repository already contains substantial foundations:

| Domain | Source evidence observed | Audit classification | What remains to prove or build |
|---|---|---|---|
| Main chat UI | `index.html`, `app.js`, `style.css` | Implemented foundation | Full ChatGPT-class feature coverage, responsive/accessibility checks, streaming and all tool workflows end-to-end |
| Backend/API | `backend/server.js`, Express route modules | Implemented foundation | Full API inventory, authorization review, contract and end-to-end tests |
| AI provider integration | OpenAI SDK import, provider fallback and cost-policy modules | Provider-dependent foundation | Confirm approved zero-cost model/provider, valid configuration, successful requests, limits and fallback behavior |
| Agent workforce | `backend/agents/agent-teams.js`, agent router/orchestration modules | Implemented foundation | Verify each specialist role, permissions, real task routing, independent review and recovery |
| Task orchestration | `backend/core/task-engine.js`, task orchestrator and persistent execution code referenced in implementation status | Implemented foundation | Real authenticated long-running task from submission through durable completion and artifact delivery |
| Capability lifecycle | `backend/capabilities/*`, capability registry and lifecycle tests | Implemented foundation | Verify lifecycle against actual providers and real isolated execution |
| Search | `backend/routes/search-routes.js`, search engine/providers/store/context modules | Implemented foundation | Provider-by-provider availability, freshness, source coverage, citations and SSRF/security testing |
| Files and knowledge | Research record exists; file extraction code includes `office-text-extractor.js` | Partially implemented / research-backed | Full owned file lifecycle, secure storage, indexing, per-user ACL, citations and deletion propagation |
| Media | `backend/media/*`, `image-service/*`, `voice-client.js`, provider status modules | Provider-dependent foundation | Test image/audio/video/music/transcription separately with actual free/local providers and inspect outputs |
| NCC communication | NCC card routes, social routes, `friends.html`, `ncc-services.html` | Partially implemented | Device binding, recovery, end-to-end tests and official-provider integrations; MTN/Airtel/Irembo are not live merely because listed |
| N-Internet | `n-internet.html`, `n-internet.js`, network routes and node-agent scripts | Early control-plane foundation | Real encrypted tunnel, routing, DNS, node-to-node connectivity, offline sync and failure tests; registration is not a functioning global network |
| Secure sandbox | `backend/capabilities/sandbox-*`, `sandbox-runner/*`, sandbox workflow/docs | Implemented but gated/provider-dependent | Real sandbox execution is billable on the documented Render path and must remain disabled under zero-cost policy unless approved |
| Commerce/payments | Commerce, Flutterwave and Nkwasibwe Pay route modules | Partial/sandbox foundation | Provider credentials and compliance; no real money movement should be inferred from simulator or architecture |
| GitHub integration | GitHub App client/routes and GitHub-related source files | External GitHub integration foundation | This is not a self-hosted CodeForge platform; full independent Git hosting, CI, package/container registries and operations remain to be built |
| Continuous research | Research workflow, parser scripts and review-agent bridge docs/code | Implemented foundation | Verify scheduled execution, ingestion, source quality, free-provider availability and safe handoff |
| Cloud platform | Render blueprint and operations integrations/docs | External hosting integration foundation | A self-owned cloud compute/storage platform is not established; managed resources can incur charges |
| Google-compatible suite | No complete native suite established by the inspected source inventory | Planned | Build equivalents independently or integrate official APIs with scopes, consent and cost gates |
| Wealth/Venture engine | Commerce, marketplace, value-engine and payment foundations | Partial | Complete opportunity/venture workflows, accounting controls, audit and real provider/compliance verification |
| Science, education, robotics, enterprise | Research/taxonomy and architecture references exist | Planned/partial | Dedicated working modules, permissions, domain-specific tests and physical-device safety controls |

## 3. ChatGPT-class capability gap

The current repository has a chat interface, provider integration foundations, agent/task orchestration, search, file-related research and media modules. This does **not** yet establish complete parity with every ChatGPT feature.

The following capabilities require an explicit feature-by-feature audit and acceptance tests:

- Conversation history, search, rename, archive, delete, edit/resend and multi-device sync.
- Reliable streaming, interruption recovery, tool-call lifecycle and citations.
- File uploads, previews, extraction, OCR, document Q&A, file search/indexing, export and deletion.
- Memory creation, user-visible controls, correction, retention and deletion.
- Image understanding, generation and editing.
- Voice input/output, live voice, transcription, language handling and audio attachments.
- Data analysis, code execution, reproducible charts, spreadsheets and downloadable artifacts.
- Web research, source inspection, citation provenance and freshness.
- Projects/workspaces, shared context and project files.
- Connectors, tool permissions, external app authorization and revocation.
- Scheduled tasks, automation, long-running Work-style execution and progress/recovery.
- Mobile usability, accessibility, localization, privacy and security controls.

Each feature must be labelled `working`, `partial`, `provider-dependent`, `planned`, or `blocked` based on evidence. Do not advertise a feature as available just because a route, button, adapter or research record exists.

## 4. Priority gaps

### P0 — correctness, security and truthful capability state
1. Produce a route-by-route API inventory and verify authentication/authorization for every sensitive route.
2. Complete NCC server-side device binding and revocation/recovery design before claiming card/device lock.
3. Verify task execution, persistence, cancellation, retries, stale-task recovery and final artifact delivery.
4. Verify file ownership, upload validation, safe preview, extraction limits, indexing status and deletion propagation.
5. Audit the shared provider cost gate to ensure paid/unknown providers are denied before network calls.
6. Keep billable Render Sandbox and paid model execution disabled under the current zero-cost policy.
7. Add a single source of truth for capability status so UI labels cannot overstate availability.

### P1 — ChatGPT-class core experience
1. Complete the feature matrix for chat, history, streaming, attachments, memory, search/citations, voice, image and data analysis.
2. Add end-to-end tests for each core user journey on mobile and desktop.
3. Ensure every tool action has server-side permission checks, bounded execution and explicit confirmation for sensitive side effects.

### P2 — ecosystem expansion
1. CodeForge beyond GitHub integration.
2. Native Mail, Drive, Documents, Sheets, Presentations, Forms, Calendar, Meetings, Maps, Translate, Photos, Video and App Market.
3. N-Internet data-plane tunnel and verified node-to-node operations.
4. Cloud compute/storage only after an approved cost model and operational design.
5. Complete Wealth/Venture, science, education, robotics and enterprise modules.

## 5. Test and release evidence

The repository's `package.json` test script includes a large sequence of Node syntax and test commands. The existing `IMPLEMENTATION_STATUS.md` records prior successful CI runs and explicitly notes that production health, provider credentials, media outputs and some end-to-end task behavior require live verification.

For this audit revision, GitHub Actions returned **no pull-request workflow runs** associated with commit `390893557074730ad9579bd246ad3e9225160a97` at the time checked. Therefore this audit document has not been represented as test-passing. No local test execution or production health check is claimed.

## 6. Recommended implementation order

1. Complete the P0 security, task, file and cost-policy audit.
2. Build a machine-readable capability registry with owner, route, dependencies, cost class, permissions, tests and evidence-backed status.
3. Complete ChatGPT-class core user journeys, prioritizing chat reliability, history, files, memory, search/citations, voice, image and data analysis.
4. Harden agent orchestration and durable jobs, then verify real task completion and artifact delivery.
5. Build CodeForge and native productivity modules incrementally.
6. Complete NCC and N-Internet data-plane security and connectivity.
7. Expand business, research, education, media, enterprise and robotics capabilities.
8. Only enable external or billable infrastructure after explicit approval and a reviewed cost ceiling.

## 7. Definition of verified

A capability can move to **verified/working** only when implementation, authorization, normal and failure-path tests, mobile usability, cost behavior, privacy/security, and end-to-end evidence all pass. A passing unit test alone is not production verification.

## 8. Release safety

This audit is documentation-only. It does not merge the PR, deploy services, change secrets, enable sandbox execution, or authorize paid services. All production-impacting and billable actions remain behind explicit owner approval.

## 9. NCC card focused security inspection (2026-12-30)

The following findings were confirmed by reading `backend/routes/ncc-card-routes.js`, `backend/routes/ncc-card-routes.test.js`, and the authentication setup in `backend/server.js` on `feature/nkwasibwe-ncc-card-preview`:

- `GET /ncc/card` and `POST /ncc/card/issue` are protected by the existing bearer-token `authenticateToken` middleware and scope card lookup/issuance to the authenticated `req.user.id`.
- Issuance requires explicit confirmation that the card is free, a selected category digit (7 or 8), and explicit consent to publicly reveal that category digit in the member number.
- The member number is generated as a unique 10-digit value in the `25087xxxxx` or `25088xxxxx` format; issuance is idempotent per user through a unique database constraint and `ON CONFLICT(user_id) DO NOTHING`.
- Rate limiting is applied to card reads and issuance when the supplied rate-limit function is configured.
- The returned card explicitly reports `paymentCard: false` and `realPaymentsEnabled: false`; this NCC membership identifier is not a payment card.
- Existing route tests cover consent, number format, account-scoped lookup, idempotent return of an existing card, and rate limiting.

**Confirmed gap:** these two card endpoints do not implement cryptographic device binding, device enrollment, device revocation, or account recovery. They currently rely on the bearer-token authentication middleware. Therefore, the product must not claim that an NCC card is locked to one phone until a server-enforced device proof is implemented and tested.

**Required safe implementation sequence before enabling a one-phone lock:**
1. Add a device enrollment flow using a non-exportable browser-held private key and a server-stored public key; never accept a client-supplied device ID as proof.
2. Add short-lived, single-use server challenges and verify signatures server-side with strict algorithm/key validation and replay protection.
3. Enforce device proof on every NCC card operation and on related sensitive NCC services, not just on the card issue screen.
4. Add explicit device replacement/recovery with verified account recovery, audit events, rate limits, and a way to revoke lost devices without permanently locking out the legitimate owner.
5. Test enrollment, valid/invalid signatures, replay, wrong-account keys, concurrent enrollment, lost-device recovery, revoked devices, and all protected endpoints.
6. Roll out in stages; do not silently lock existing members out. Keep the existing bearer-token-only path clearly marked as not device-bound until migration is complete.

No device-binding code, database migration, secret, paid service, deployment, or production setting was changed during this focused inspection.
