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

On scheduled or manually dispatched runs from main only, the workflow requests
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
  jobs. Specialists run in parallel batches of at most two.
- The server uses the configured local-model adapter for reviews. Role-specific
  prompts require evidence, confidence, risks, licensing and cost assessment,
  and testable recommendations. No paid hosted model or paid search is called
  by this review worker.

The worker is enabled only when IRHCF_RESEARCH_REVIEW_AGENT_ENABLED=true and a
local-model endpoint is configured. The endpoint must be verified as genuinely
local and free before enabling it.

## 4. Automatic research-to-Software-Factory candidate handoff

research-review-auto-build-bridge.js evaluates completed specialist results.
It creates a Software Factory task only when all reports and structured
recommendations are valid, no specialist vetoes the change, an independent
security reviewer recommends implement with confidence at least 0.8, and at
least one non-security specialist independently recommends implement with
confidence at least 0.8.

The bridge resolves the configured owner account for task attribution, creates
a task tagged source=irhcf_software_factory_request and workspace=build, and
records the research task ID and consensus policy in task metadata. A unique
metadata index plus a PostgreSQL advisory lock prevents duplicate candidate
tasks after retries or worker restarts.

The task enters the existing Software Factory candidate pipeline. Its prompt
requires repository inspection, SHA-256 base-file fingerprints, a complete
structured patch, tests, and documentation. The existing execution engine
filters available providers through the configured cost policy; if no allowed
provider is available, the task must fail rather than bypass the budget gate.

This is autonomous candidate creation, not permission to alter production.
Candidates do not modify main, merge, deploy, publish, spend money, or change
credentials. Human review and a separate promotion gate remain mandatory.

## 5. Manual owner approval endpoint

A completed review can also be handed off manually through
POST /api/research-review/:taskId/approve-implementation. It requires an
authenticated platform-owner session, the exact phrase
APPROVE_IMPLEMENTATION, a bounded owner-written scope, complete specialist
reports, an independent security approval, and a high-confidence
implementation recommendation.

GitHub OIDC and service tokens are explicitly denied on this route. The
approval service records the approval and task in PostgreSQL and prevents
duplicate task creation. The authenticated owner ID must match
HAND_OF_GOD_OWNER_USER_ID exactly; there is no email-only authorization
fallback. If the configured numeric owner ID is not the ID emitted by IRHCF
authentication, a verified account-ID mapping is required before manual
approval can work. The owner email, if configured, is used only to resolve
the database account that owns a background-created task, not to authorize a
request.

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
- Configure IRHCF_LOCAL_LLM_BASE_URL and IRHCF_LOCAL_LLM_MODEL to a verified
  local/free endpoint. Then set IRHCF_RESEARCH_REVIEW_AGENT_ENABLED=true.
- HAND_OF_GOD_OWNER_USER_ID and HAND_OF_GOD_OWNER_EMAIL must identify the
  intended platform owner and corresponding database account for automatic
  task attribution.
- The paid Render Sandbox is not enabled. If the existing zero-cost isolated
  runner is unavailable, the candidate service must report static checks
  separately and must not claim isolated tests passed.
- This PR has not been merged or deployed. After deployment, verify the
  backend health endpoint, OIDC ingestion, worker state, queue counts, local
  model status, and candidate task lifecycle before declaring production
  operation successful.
