# NCC Completion Master Specification
Version: 1.0
Date: 2026-12-31
Status: implementation specification; not a claim of production readiness

## 1. Purpose and truthfulness rules
NCC (Nkwasibwe Communication Card) is the identity, communication, social and service-access layer of Nkwasibwe IRHCF. It is not itself a mobile network operator, bank, card scheme, spectrum licensee, satellite operator or payment institution. Features that require carrier, payment, identity, numbering, emergency-service or regulatory authorization remain integration-gated until written authorization, credentials, compliance review and end-to-end tests exist.

A feature is only labelled COMPLETE when its code, migrations, authorization, abuse controls, observability, automated tests, manual device tests, failure/recovery tests and documentation are present. A mock, preview, UI label, queued integration or successful unit test alone is not production proof.

Development and default operation remain zero-cost. Do not enable paid APIs, hosting, TURN relays, SMS, phone numbers, payment processing, model inference or external infrastructure without the owner's explicit prior approval. Prefer self-hosted/open-source implementations and local tests. Never promise permanent zero-cost global voice/video or carrier connectivity: bandwidth, relays, numbering and operator access may have unavoidable costs.

## 2. Repository baseline observed
- `ncc-card.html` renders a free membership-card view and calls `/api/ncc/card`.
- `backend/routes/ncc-card.js` creates `ncc_cards`, enforces one card per user and a unique card number, and returns a non-payment membership card.
- New card issuance now generates a ten-digit numeric member number beginning with Rwanda country code `250`, followed by seven cryptographically generated digits. A database uniqueness constraint and bounded collision retry protect uniqueness during concurrent issuance. Existing legacy card numbers are not silently rewritten by this change; a separately reviewed migration is still required before claiming every historical card follows the new format.
- Card response exposes status and expiry but does not yet enforce a complete lifecycle, verified-device binding, recovery flow or full audit event model.
- The UI lists communication, airtime, data, transfers, bills and merchant services, while explicitly warning that these are not activated by the membership card alone.
- The repository also contains social and N-Internet entry points, but their presence does not prove feature completeness.

## 3. Product domains and required capabilities

### 3.1 Identity, membership card and account security
- Unique immutable NCC member identifier; collision-safe allocation; database uniqueness; no predictable sequential IDs.
- Membership card issue, view, renew, suspend, revoke, replace and recover.
- Card/account relationship and lifecycle audit.
- Device enrollment with cryptographic key pair generated on-device; private key never uploaded.
- Device verification, trusted-device list, session/device revocation and suspicious-login alerts.
- Password/passkey support as available, MFA, recovery codes, secure session rotation, logout-all-devices and refresh-token revocation.
- Step-up authentication for financial, card, device and account-security changes.
- PINs and recovery secrets stored only as strong salted hashes or protected platform credentials; never return PIN/CVV/secret material to clients.
- Privacy consent, data export, account deletion workflow and retention rules.

### 3.2 Contacts and discovery
- Address-book access only after explicit Android permission and clear purpose; provide manual contact entry and username search.
- NCC ID, username, verified phone/email where verification is actually completed, profile visibility and contact requests.
- Contact sync with deduplication, user-controlled upload, revocation and deletion.
- Block, mute, report and restrict; never reveal private phone numbers by default.
- Business and organization directories with verification evidence and expiry.

### 3.3 Private messaging
- One-to-one and group conversations; text, reply, edit, delete-for-me/delete-for-everyone with clear time/policy semantics, reactions, forwarding, pins, archive, search and unread state.
- Attachments: images, video, audio, documents, contacts and location with MIME allowlist, size limits, malware scanning where feasible, signed short-lived access URLs and private object authorization.
- Message states: queued, sent, delivered, read, failed; idempotency keys and durable retry.
- Offline outbox, reconnect sync, multi-device session management and conflict handling.
- Typing and presence are optional, privacy-controlled, rate-limited ephemeral signals.
- End-to-end encryption design must be reviewed against a published protocol; do not invent cryptography. Establish device identity keys, prekeys, session establishment, forward secrecy, key rotation, safety-number/key-change warnings, group membership changes, attachment encryption and encrypted backup design. Server-side search/moderation cannot read E2EE content; abuse reporting must allow user-submitted selected plaintext/evidence.
- Do not claim E2EE until independent cryptographic review and cross-device interoperability tests pass.

### 3.4 Voice and video
- One-to-one audio/video and group calls, incoming/outgoing call states, accept/decline/busy/cancel, mute, speaker, camera toggle/switch, device selection, call history and missed calls.
- WebRTC media, authenticated signaling, ICE candidate exchange, STUN/TURN configuration, reconnection, adaptive bitrate, network quality and call telemetry.
- DTLS-SRTP media security and signaling security; E2EE claims require separate design and verification.
- Android Telecom integration only with appropriate OS permissions and supported implementation.
- Group calling needs SFU/media infrastructure or carefully bounded peer mesh. TURN/SFU bandwidth may incur cost; keep disabled unless approved and capacity-tested.
- Browser/device permission denial, backgrounding, battery, weak network, NAT/firewall and app lifecycle tests.

### 3.5 Social network
- Profiles, avatars, cover images, privacy audiences, posts, media, stories with expiry, feed ranking, reactions, comments, shares, follows/friends, pages, groups, events, creator profiles and notifications.
- User controls for visibility, mentions, tags, message requests and feed preferences.
- Report, block, mute, admin roles, moderation queue, appeals, spam/rate limits and transparent enforcement records.
- Content upload safety, copyright report workflow, age-appropriate protections and location privacy.
- Live video is a separate gated capability requiring streaming infrastructure, moderation and bandwidth budget.

### 3.6 Carrier and telecom services
- Operator-neutral integration adapter and per-country capability registry.
- Operator discovery, subscriber eligibility, consent, service catalog and explicit provider branding.
- Airtime/data balance, purchase, bundle activation, usage history, top-up and service status only when a carrier API/contract grants access.
- SMS/voice termination, caller ID, forwarding, voicemail, roaming, number portability and emergency services only through authorized telecom partners and national regulatory arrangements.
- eSIM/SIM lifecycle only through supported device hardware, GSMA-compliant provisioning ecosystem and mobile network operator authorization.
- Do not spoof caller ID, create unauthorized mobile numbers, bypass carrier billing or imply NCC card creates cellular coverage.

### 3.7 Wallet, mobile money and merchant payments
- Separate NCC membership identity from stored-value wallet and payment instruments.
- Double-entry ledger, immutable transaction journal, idempotent payment requests, transaction state machine, reconciliation, refunds, disputes, limits, receipts and audit trail.
- MTN MoMo and Airtel Money adapters behind feature flags, with sandbox tests and provider-specific country products.
- Explicit user confirmation for amount, currency, recipient, fees and final execution; show pending/success/failed distinctly.
- Webhook signature validation, replay protection, duplicate event handling, reconciliation jobs and fraud controls.
- No live money movement until licensing/partner approval, credentials, legal review and test certification are complete.

### 3.8 Business, support and administration
- Verified business profiles, catalogs, orders, customer support inbox, invoices, payment requests, staff roles, analytics and APIs.
- Admin RBAC, least privilege, MFA, dual control for sensitive actions, audit history, incident response and break-glass access.
- Report queues, moderation tools, fraud alerts, user appeals and support case tracking.
- Admins must not have routine access to E2EE message plaintext.

### 3.9 Notifications and reliability
- In-app notification inbox, push integration, user preferences, quiet hours, deduplication and delivery status.
- Push payloads must not expose message content or secrets by default.
- Durable queues, idempotent workers, bounded retries, dead-letter queue, rate limits, backpressure and graceful degradation.
- Backups, restore drills, disaster recovery, observability, alerting and status page.

## 4. Required service architecture
- API gateway: authentication, schema validation, rate limiting, request IDs and versioning.
- Identity service: accounts, devices, sessions, recovery and consent.
- NCC card service: card lifecycle and member-number allocation.
- Contacts service: discovery, requests and blocks.
- Messaging service: conversations, encrypted envelopes and delivery state.
- Media service: metadata, encrypted object storage abstraction and expiring access.
- Calling signaling service: authenticated call state and WebRTC signaling.
- Social service: feed, posts, reactions, groups and moderation.
- Telecom adapter service: provider capability registry and signed callbacks.
- Wallet/ledger service: separate financial boundary and reconciliation.
- Notification service: in-app and optional push.
- Admin/audit service: immutable security-relevant events.
- Durable task/event queue; independent workers; sandboxed media/file processing.
- PostgreSQL constraints/transactions; migrations; backup/restore.
- Feature flags default OFF for external integrations and cost-bearing services.

## 5. Security and privacy acceptance criteria
- OWASP MASVS-aligned mobile review: storage, crypto, auth, network, platform, code, resilience and privacy.
- TLS in transit; encryption at rest; secret manager or protected environment; rotation; no secrets in repository/logs.
- Object-level authorization for every conversation, attachment, contact, card, wallet and business resource.
- CSRF protection where cookie sessions are used; strict CORS; CSP; input/output validation.
- Rate limits for login, OTP, contact discovery, messages, uploads, calls, payments and reports.
- Abuse/spam controls and safe upload handling.
- Audit security changes, financial state transitions, admin actions and device enrollment/revocation.
- Threat model: account takeover, SIM swap, malicious insiders, stolen devices, replay, enumeration, spam, malware, payment fraud, metadata leakage and denial of service.

## 6. Test and release gates
Each domain needs unit tests, integration tests against a disposable local database, API authorization tests, migration tests, negative tests, concurrency/idempotency tests, load tests appropriate to target, Android tests on supported hardware, accessibility checks and recovery drills.
Release gates:
1. Requirements mapped to tests.
2. Code review and static analysis.
3. Database migration tested forward and recovery strategy documented.
4. Security and privacy checks passed.
5. Integration contract verified in provider sandbox where applicable.
6. No unexpected paid dependency or external egress.
7. Owner approval before production deployment or enabling any paid/provider integration.
8. Rollback and backup restore verified.

## 7. Implementation order (NCC first)
1. Inventory and test current NCC routes, schema, UI and authentication.
2. Correct member-number standard and card lifecycle; add device binding and security audit.
3. Contacts/directory, blocks and privacy.
4. Private messaging foundation and attachments.
5. Notifications and offline synchronization.
6. Voice/video calling foundation with local test peers; no paid TURN/SFU by default.
7. Social feed, groups, pages, stories and moderation.
8. Wallet ledger simulation/local tests, then provider sandbox adapters; no real money movement.
9. Carrier capability registry and authorized MTN/Airtel integration only after approvals.
10. Business/admin, analytics, resilience, security review and end-to-end release certification.

## 8. Research evidence register (initial sources; not exhaustive)
- MTN MoMo Rwanda developer resources: https://momodeveloper.mtn.co.rw/content/html_widgets/2f6tt.html
- Airtel Rwanda developer portal: https://developers.airtel.co.rw/home
- Airtel Africa developer portal: https://developers.airtel.africa/
- Airtel Africa API launch and collection/disbursement overview: https://www.airtel.africa/assets/pdf/press-release/Airtel-Africa-Developer-Portal_ENGLISH.pdf
- WhatsApp end-to-end encryption: https://faq.whatsapp.com/820124435853543/
- WhatsApp Communities: https://faq.whatsapp.com/495856382464992/
- WhatsApp Calling: https://www.whatsapp.com/calling
- Meta Facebook product overview: https://www.meta.com/facebook-app/
- GSMA consumer and IoT eSIM: https://www.gsma.com/solutions-and-impact/technologies/esim/about/
- Android Telecom ConnectionService: https://developer.android.com/reference/android/telecom/ConnectionService
- WebRTC peer connections: https://webrtc.org/getting-started/peer-connections
- OWASP MASVS: https://mas.owasp.org/MASVS/
- ITU emergency telecommunications: https://www.itu.int/en/mediacentre/backgrounders/Pages/emergency-telecommunications.aspx

Research rule for detailed implementation: for every feature/subfeature, create a source matrix of at least 10 relevant authoritative product, standards, security or engineering sources where available; distinguish official specifications from secondary commentary, record the date checked, extract requirements, and map each requirement to implementation and tests. Do not pad the matrix with irrelevant websites or claim ten sources were checked when they were not.

## 9. Definition of done
NCC is complete only when every applicable capability above is implemented, tested and documented; carrier/payment-dependent capabilities are either fully authorized and certified or explicitly marked unavailable behind disabled feature flags. A product page, placeholder, mock balance, demo call or unconnected button is not a completed feature.



## NCC-03 implementation slice: consent-based contact discovery

Implemented on this branch:
- Adds authenticated `POST /api/social/contacts/match` for opt-in email-address matching.
- Requires explicit `consent: true`; accepts at most 200 candidate addresses per request; normalizes and de-duplicates valid email addresses.
- Matches only accounts whose searchable flag and profile visibility both allow public discovery; excludes the signed-in account and both directions of blocked relationships.
- Returns only matched account IDs and display names, never the submitted email addresses.
- Does not create a contacts table or persist submitted addresses. The response declares `retention: "not-stored"` and is marked `Cache-Control: no-store`.
- Adds tests for missing consent, input bounds, normalization/deduplication, privacy filters, blocked-account exclusion and the no-valid-address path.

Existing social foundations already include friend requests, accept/decline/cancel, friend lists, blocking/unblocking, public people search, profile visibility, online-status visibility, read-receipt settings and friend-request audience controls. These are existing repository capabilities, not newly implemented by this slice.

Remaining NCC-03 work:
- This first matching endpoint supports email only. Phone-number matching must not be added until the account phone-number schema, verification status, normalization rules and anti-enumeration policy are reviewed.
- Add explicit rate limiting and abuse telemetry for contact matching; enforce a server-side rolling quota before production exposure.
- Add a user-facing consent explanation, one-time contact selection, permission revocation and a clear "do not upload/store my address book" UX in Android/web clients.
- Expand integration tests against disposable PostgreSQL, verify block and privacy behavior end-to-end, and run the backend CI suite. The tests authored in this branch have not yet been executed in this environment.
- Device-bound signature enforcement must be integrated from the existing NCC device-security PR chain before this route is treated as protected by device identity; bearer authentication alone is not the final device-security gate.


## NCC-04 implementation slice: durable chat abuse guard

Existing repository capabilities inspected:
- Durable one-to-one and group conversations with membership checks.
- Message history pagination, replies/threads, reactions, forwarding, pinning, disappearing-message preferences and per-user hiding.
- Delivery records, read-receipt privacy, typing/presence, server-sent conversation events, media upload metadata and in-app notifications.
- Blocking checks prevent message creation when a conversation contains a blocked participant.

Newly implemented on this branch:
- Message creation now applies an atomic PostgreSQL-backed per-account quota: at most 30 message submissions per one-minute window. Concurrent requests serialize through the unique `(user_id, action)` row and conditional upsert.
- Quota rejection returns HTTP 429, a `Retry-After: 60` header and stable `CHAT_RATE_LIMITED` code.
- Message creation responses use `Cache-Control: private, no-store`.
- A route test verifies quota rejection occurs before conversation/message writes.

Security and product limits:
- This quota is an application-level per-account abuse guard; production also needs edge/IP/device rate limits, adaptive abuse detection, moderation telemetry and load tests.
- Existing message storage is plaintext server-side. **End-to-end encryption is not implemented** and must not be claimed. Do not bolt on an ad-hoc cipher. A production E2EE design needs a reviewed protocol (e.g. Signal Protocol), audited client cryptography, identity-key verification, multi-device key management, safety-number/key-change UX, encrypted attachment key handling, backup/recovery decisions and interoperability tests.
- OS push delivery, robust offline synchronization and mobile client behavior require separate implementation and device testing.
- Automated tests were authored but have not yet been run in this environment; CI must pass before merge.


## NCC-04 implementation slice: idempotent message retries

- Added nullable `social_messages.client_message_id` (UUID) and a partial unique index on `(sender_id, client_message_id)`.
- Message clients may send a UUID `clientMessageId` with a message. If a request is retried after a timeout or reconnect, the server returns the original message with `duplicate: true` instead of inserting a second copy.
- The uniqueness constraint is enforced by PostgreSQL, so concurrent retries cannot create two rows for the same sender/key. Reusing a key for a different conversation or message body returns HTTP 409 rather than silently replaying unrelated content. Requests that omit the optional field retain the existing behavior.
- Added tests for malformed UUID rejection and duplicate retry replay.
- This is a server-side idempotency primitive only. A durable Android/web outbox, encrypted local queue, retry scheduler, ordering strategy, cursor-based reconnect catch-up and multi-device conflict behavior still need client implementation and integration testing.


## NCC-04 implementation slice: incremental reconnect catch-up

- Added `GET /api/social/conversations/:conversationId/messages/sync?afterId=<message-id>&limit=<1..100>`.
- The endpoint checks conversation membership, returns visible/non-expired messages in ascending ID order, and provides `hasMore` plus `nextAfterId` for bounded pagination.
- Incoming messages in the catch-up page receive delivery records idempotently; delivery events are published when new records are created.
- Catch-up responses are `private, no-store`. The sync endpoint deliberately does not advance `last_read_at`; reconnecting to catch up is not treated as the user opening/reading the latest conversation.
- Added route tests for invalid cursor rejection, ascending cursor paging, delivery tracking, no-store behavior and ensuring catch-up does not advance read receipts.
- This endpoint is a server-side synchronization primitive. It does not provide a durable client outbox, encrypted local storage, push wakeups, robust ordering across deleted/expired messages or a complete multi-device conflict protocol.


## NCC-04 browser-client offline outbox (limited first slice)

- The Friends messaging composer now assigns a cryptographically generated UUID `clientMessageId` to each send and includes it in the server request.
- If a text-only send fails because the browser is offline or the fetch fails at the network layer, the client stores a pending item in a per-account localStorage queue and retries when connectivity returns or the conversation is reopened.
- Successful retry removes the queued item. The server idempotency key prevents a timeout-after-commit retry from creating a second message.
- Attachments and voice notes are intentionally not queued: their upload lifecycle needs a separate resumable, integrity-checked design.
- Security limitation: localStorage is not encrypted at rest and is accessible to same-origin JavaScript. This queue is a best-effort convenience, not an encrypted secure outbox. Do not store sensitive message content in it; encrypted IndexedDB storage and an audited client-side key protocol are required before presenting secure offline messaging.
- This is the existing browser client, not a native Android application. The repository tree currently contains no Android Gradle project or native Android client source, so Android-specific implementation cannot yet be built or tested from this repository.


### Browser outbox safeguards added

- Bound the per-account browser queue to 50 text messages and reject additional queueing when full instead of silently overwriting pending messages.
- Validate queued message shape, conversation ID, UUID idempotency key and 5,000-character body limit when reading persisted entries.
- Require a resolved positive account ID before queueing, avoiding storage under a shared "unknown" account key.
- Queue remains best-effort, browser-local and unencrypted; it is not suitable for sensitive content and is not the native Android outbox.

## NCC device-security dependency and release gate (verified 2026-12-31)

The completion branch does **not** currently contain the server-side NCC signed-device proof implementation. The proposed implementation is tracked separately in draft PR #636, with browser enrollment/recovery end-to-end tests in draft PR #643. Both PRs were observed open and unmerged during this review. Their code must not be treated as part of this branch or as deployed functionality.

The proposed PR #636 design includes:
- P-256 device key enrollment, with a non-exportable browser private key and server-side public JWK.
- Authenticated requests signed over uppercase method, exact path plus query, timestamp, fresh nonce and SHA-256 digest of the exact request-body bytes.
- Server verification of active device binding, matching device UUID, five-minute clock-skew limit, signature encoding and PostgreSQL-backed nonce replay rejection.
- Fail-closed behavior for proof/database failures, no-store responses after successful proof, and bounded expired-nonce cleanup.
- Account authentication plus device proof for routes mounted under /api/social and device-bound NCC card operations; initial unbound bootstrap is intended to be narrowly scoped to card enrollment only.

These are **proposed branch changes**, not verified functionality in the completion branch. Before depending on them:
1. Review and merge the device-security PR chain in dependency order, after resolving conflicts and obtaining passing CI.
2. Confirm that the exact server middleware is mounted on every protected route and that raw request bytes are captured before JSON parsing.
3. Run integration tests for active, missing, mismatched and revoked bindings; timestamp boundaries; malformed signatures; duplicate and concurrent nonces; query-string/body tampering; and database outage fail-closed behavior.
4. Verify enrollment, recovery, key rotation/revocation and logout/recovery semantics with real supported browsers and Android hardware. Native Android Keystore SDK source is not proof of a complete Android application or production integration.
5. Keep any route without enforced device proof explicitly marked as bearer-authenticated only; do not describe it as device-bound.
6. Do not claim production readiness until independent security review, operational monitoring and rollback/recovery checks pass.

No paid infrastructure or external service is required for the local implementation/test work described above. Production activation remains subject to the zero-cost and explicit-approval policy in this specification.

## NCC device-security dependency graph and current CI evidence (reviewed 2026-12-31)

The device-security work is a stacked pull-request series, not a single standalone change. The currently observed open Draft PR dependency chain is:

- #613 NCC card preview -> #614 privacy-safe member-number issuance and #616 device enrollment foundation share the feature/nkwasibwe-ncc-card-preview base.
- #616 -> #617 -> #618 -> #619 -> #620 -> #621 -> #622 -> #623.
- #623 -> #626 -> #627.
- From #627, #628 (password re-authentication proof) and #629 (password/Google identity proof) are related recovery-proof work; #630 isolates Google recovery callback; #631 adds recovery-code issuance API; #632 adds recovery-code UI; #633 serializes recovery-code replacement; #634 encrypts native OAuth recovery context; #635 composes the recovery runtime.
- #635 -> #636 adds the browser enrollment/replacement-recovery flow, signed NCC card/social requests, nonce replay protection and native SDK signer starters.
- #636 -> #643 adds executable browser enrollment and replacement-recovery tests.
- #662 is a separate branch based on main; it does not contain this stacked device-security chain.

PRs #616 through #636 and #643 were observed open and Draft during this review. Do not merge a child PR before its base dependency is integrated, or the branch may depend on code that is not present in main. Review each PR's diff and CI in dependency order; resolve sibling/parallel proof branches (#628/#629) deliberately rather than assuming both are automatically included.

Latest CI evidence observed:
- PR #636 current head c74b913fd22403cff6470a18c3c7af1b5094b264: NCC Verified Device Recovery Validation, Backend Node Tests and NCC Native SDK Validation all completed successfully (run IDs 52741856464, 52741856681 and 52741856521).
- PR #643 head b56b8d8b0e12204cc001bb2c1c2c11b4dbb67b11: NCC Verified Device Recovery Validation and Backend Node Tests completed successfully (run IDs 52723796461 and 52723796365).
- These results validate those respective stacked branch heads; they do not mean the code is in main, deployed, or tested on a physical Infinix Smart 10.
- PR #662 head 317f08c4c690e47ef46437a0b9c918eb4e4aeada has no workflow runs returned at this review. Its own changes therefore remain unverified by CI.

Recommended integration sequence: review the root card-preview/member-number prerequisites, then integrate the device-enrollment and recovery stack in base-to-head order, rerun full backend and native validation on the resulting integrated head, and only then rebase/reconcile PR #662 and test the combined result. Keep all PRs Draft until integration, security review, and required device testing are complete. Do not merge, deploy, add secrets, or enable paid services as part of this documentation step.

## NCC integration review follow-up (verified 2026-12-31)

A direct comparison of the current pull-request metadata and changed-file patches identified a concrete integration dependency:

- PR #662 is based directly on `main` and its head is `215a2591a18aa6e1531149d3a3b86c3527014fc0`.
- PR #636 is based on `feature/ncc-recovery-runtime-composition`, not on `main`; its current head is `c74b913fd22403cff6470a18c3c7af1b5094b264`.
- PR #643 is based on `feature/ncc-device-recovery-browser-ui`; its current head is `b56b8d8b0e12204cc001bb2c1c2c11b4dbb67b11`.
- Both PR #662 and PR #636 modify `backend/routes/social-routes.js`. The #636 patch adds mandatory NCC device-proof middleware to the router factory and mounts it with `router.use(deviceProof)`; the #662 patch adds contact matching, cursor catch-up, rate limiting and message idempotency to that same router. The #662 branch does not contain the #636 device-proof middleware.

**Required integration rule:** do not simply merge or cherry-pick the #662 version of `social-routes.js` over #636. First integrate the prerequisite device-security stack in its declared base-to-head order. Then reapply/reconcile the #662 route changes while preserving the mandatory authenticated device-proof middleware, its fail-closed behavior, raw-body signature verification and all existing router wiring. Recheck `backend/server.js` route composition and test every newly added endpoint with missing, revoked and valid device bindings. Verify that public/unauthenticated routes are not accidentally moved behind the device-proof gate and that the intended bootstrap exceptions remain narrow.

Current CI snapshot:
- PR #662 head `215a2591a18aa6e1531149d3a3b86c3527014fc0`: on the latest status refresh, General Chat focused validation completed successfully (run 52929220857); IRHCF CI, IRHCF Architecture Validation and Backend Node Tests remained queued (runs 52929220853, 52929220874 and 52929220869). Queued is not passed.
- PR #636 head `c74b913fd22403cff6470a18c3c7af1b5094b264`: NCC Verified Device Recovery Validation, Backend Node Tests and NCC Native SDK Validation completed successfully (run IDs 52741856464, 52741856681, 52741856521).
- PR #643 head `b56b8d8b0e12204cc001bb2c1c2c11b4dbb67b11`: NCC Verified Device Recovery Validation and Backend Node Tests completed successfully (run IDs 52723796461, 52723796365).

These CI results apply only to the listed branch heads. They do not prove that the combined #636 + #662 code passes, that the stack is merged into `main`, or that the app works on physical Android hardware. Keep all PRs Draft; no merge, deployment, paid service activation or production-secret change is authorized by this review.

## Integration gate update: prerequisite branch divergence (2026-12-31)

A GitHub compare of `main` against `feature/ncc-device-recovery-browser-ui` returned `diverged`: the device-recovery branch is 323 commits ahead and 11 commits behind `main`. It changes a broad set of authentication, recovery, payment-simulator, device-binding, server-wiring, frontend and test files. Therefore it is not safe to merge PR #636 directly into `main`, nor to transplant only its social-router middleware into PR #662.

The #636 branch also has a non-main base (`feature/ncc-recovery-runtime-composition`). The dependency stack must be reconciled with current `main` first, in small reviewable stages, with conflicts and behavior changes inspected. The branch divergence is a hard integration blocker, not a routine one-file conflict.

**Next safe sequence**
1. Freeze the current Draft PRs; do not merge, rebase, force-push or deploy the 323-commit branch as a shortcut.
2. Review the full prerequisite chain and establish which commits are already represented in current `main`; compare each stack segment against `main` and retain only necessary, reviewed changes.
3. Port/rebuild the minimum device identity, enrollment, nonce, signed-request verification and recovery dependencies on a branch based on current `main`.
4. Validate the exact request-byte capture and canonical method + path/query + timestamp + nonce + body digest end-to-end; verify replay rejection, expiry, revoked devices and database-failure fail-closed behavior.
5. Integrate #662 social features only after the device-proof foundation is tested. Keep contact discovery consent-bound, ephemeral and abuse-limited; preserve message idempotency and cursor sync.
6. Run the full backend suite, architecture validation, native SDK interoperability tests and browser tests on the combined branch. Only then request human security review and consider marking a PR ready.

No code merge or branch rewrite was performed in this review. PR #662 remains Draft. Its current head `8633f918cee77e295d2de565c3c0dbaed86cb3ab` had all four workflows queued at the latest status read; none of those queued results count as a pass. The previously successful #636/#643 checks apply only to their own historical heads and do not validate the combined result.
