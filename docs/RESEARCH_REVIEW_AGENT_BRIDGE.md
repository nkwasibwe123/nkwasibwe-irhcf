# Nkwasibwe IRHCF continuous research and candidate-build pipeline

## 1. Research collection

The GitHub Actions workflow runs every five minutes when GitHub permits scheduled
execution. It checks public releases from ten AI, agent, developer-tool, and
security projects plus recent arXiv papers in relevant computer-science areas.
Each signal receives a stable SHA-256 task ID, source URL, summary, topic labels,
and specialist review roles. Every task includes an independent security
reviewer.

Research output is evidence, not an implementation instruction. The collector
never executes downloaded code.

## 2. Authenticated delivery

On scheduled, manually dispatched, or trusted main-push runs, the workflow requests
a short-lived GitHub Actions OIDC token. The backend verifies the signature
against GitHub's public JWKS and checks issuer, audience, repository, repository
owner, main branch, event type, and exact workflow reference. Pull-request
runs and unrelated workflows cannot ingest research. No long-lived ingestion
secret is required.

The endpoint is POST /api/research-review/ingest. Queue status is available at
GET /api/research-review/status. The endpoints are also owner-session protected;
OIDC is limited to research ingestion and status and cannot approve builds.

## 3. Durable queue and specialist review

- research-review-postgres-queue.js stores jobs in PostgreSQL with unique task
  IDs, idempotent ingestion, bounded JSON payloads, retries, and durable status.
- Claims use FOR UPDATE SKIP LOCKED and 15-minute leases, so multiple workers
  can safely process different jobs and recover expired work.
- research-review-worker.js polls continuously while its supervised process is
  running. It retries transient failures up to three times.
- research-review-agent-bridge.js maps source signals to bounded specialist
  jobs. Specialist roles are dispatched sequentially per source; durable queue
  claims allow safe horizontal scaling when additional workers are configured.
- The server permits only a local endpoint that passes the local-endpoint policy
  or a provider explicitly marked free_quota with both remaining-quota and
  terms-verification flags. Zero-cost tasks never fall back to paid providers.
- Role-specific prompts require evidence, confidence, risks, licensing and cost
  assessment, and testable recommendations. No paid hosted model or paid search
  is called by this review worker.

The worker is enabled only when IRHCF_RESEARCH_REVIEW_AGENT_ENABLED=true and at
least one provider is currently eligible under the zero-cost policy. Supported
free-quota providers require IRHCF_<PROVIDER>_COST_CLASS=free_quota,
IRHCF_<PROVIDER>_FREE_QUOTA_AVAILABLE=true, and
IRHCF_<PROVIDER>_TERMS_VERIFIED=true. These flags must be set only after the
provider account's actual free quota and terms have been checked.

## 4. Automatic research-to-Software-Factory candidate handoff

research-review-auto-build-bridge.js evaluates completed specialist results.
It creates a Software Factory task only when all reports and structured
recommendations are valid, no specialist vetoes the change, an independent
security reviewer recommends implement with confidence at least 0.8, and at
least one non-security specialist independently recommends implement with
confidence at least 0.8.

The bridge keeps HAND_OF_GOD_OWNER_USER_ID as the external platform-owner
identity and separately resolves the authenticated PostgreSQL account used for
`tasks.user_id`. It prefers HAND_OF_GOD_OWNER_DB_USER_ID (the internal
`users.id` from the signed-in account's GET /api/me response), with the legacy
HAND_OF_GOD_OWNER_EMAIL as an optional account-resolution fallback only. The
external owner ID is recorded in task metadata and is not replaced by the
database serial ID. If neither account mapping is configured, the review is
stored and the blocked handoff is replayed after mapping becomes available.
The bridge creates a task tagged source=irhcf_software_factory_request and
workspace=build, and records the research task ID and consensus policy in task
metadata. A unique metadata index plus a PostgreSQL advisory lock prevents
duplicate candidate tasks after retries or worker restarts.

The task enters the existing Software Factory candidate pipeline. Its prompt
requires repository inspection, SHA-256 base-file fingerprints, a complete
structured patch, tests, and documentation. The existing execution engine
filters available providers through the configured cost policy; if no allowed
provider is available, the task must fail rather than bypass the budget gate.

This is autonomous candidate creation, not permission to alter production.
Candidates are staged outside the production checkout and, after static
validation, are published to a dedicated research branch as a GitHub draft PR.
GitHub Actions CI then runs against that draft. No candidate is merged or
deployed automatically, no money is spent, and no credentials are changed.
Human review and a separate promotion gate remain mandatory.

## 5. Manual owner approval endpoint

A completed review can also be handed off manually through
POST /api/research-review/:taskId/approve-implementation. It requires an
authenticated platform-owner session, the exact phrase
APPROVE_IMPLEMENTATION, a bounded owner-written scope, complete specialist
reports, an independent security approval, and a high-confidence
implementation recommendation.

GitHub OIDC and service tokens are explicitly denied on this route. The
approval service records the approval and task in PostgreSQL and prevents
duplicate task creation. HAND_OF_GOD_OWNER_USER_ID remains the external owner
identity. The authenticated session must match HAND_OF_GOD_OWNER_DB_USER_ID,
which maps that external identity to the existing PostgreSQL users.id account.
The email mapping, if used as a legacy fallback for background task attribution,
does not authorize owner actions.

Example request body:

```json
{
  "approvalPhrase": "APPROVE_IMPLEMENTATION",
  "scope": "Implement the reviewed feature, add regression tests, and keep all changes in an isolated candidate workspace."
}
```

## 6. Operational limits and required setup

- GitHub's five-minute schedule is periodic, not uninterrupted real-time
  compute. GitHub may delay or disable schedules under platform conditions.
- Render Free services may sleep. A scheduled ingestion request wakes the
  backend, but cold starts and model latency can delay work.
- Configure IRHCF_LOCAL_LLM_BASE_URL and IRHCF_LOCAL_LLM_MODEL only for a
  verified private/authenticated local endpoint, or configure explicit free-
  quota eligibility and terms flags for Groq, Gemini, or OpenRouter. Then set
  IRHCF_RESEARCH_REVIEW_AGENT_ENABLED=true.
- Keep HAND_OF_GOD_OWNER_USER_ID set to the external platform-owner identity
  (the configured 16-digit value); do not replace it with a PostgreSQL serial ID.
- Set HAND_OF_GOD_OWNER_DB_USER_ID to the internal `users.id` returned by
  GET /api/me while signed in to the intended IRHCF owner account. This is the
  authenticated account mapping used for task attribution and owner-only routes.
- HAND_OF_GOD_OWNER_EMAIL is an optional legacy account-resolution fallback
  for automatic task attribution only. It is not an authorization identity.
- If no database mapping is present, completed reviews remain safely stored and
  blocked handoffs are replayed after the mapping is configured.
- The paid Render Sandbox is not enabled. If a verified zero-cost isolated
  runner is unavailable, IRHCF performs static checks, publishes a draft PR,
  and relies on GitHub Actions CI. It must not claim isolated sandbox tests
  passed.
- The production deployment is live. The collector has successfully submitted
  42 review tasks through GitHub OIDC; the worker status endpoint is used to
  report queue counts and the latest processing outcome. A first processing
  attempt failed with a network fetch error on the configured local model, so
  zero-cost provider fallback is being enabled and must be verified before
  claiming that specialist reviews are completing.
