# NKWASIBWE IRHCF — Testing & Quality Assurance

Repeatable zero-cost test gate for NCC account/card issuance, device enrollment, signed requests, browser integration, N-Internet routing, and N-rendering power routes.

## Run the NCC gate locally

From the repository root, run:

    node backend/scripts/ncc-quality-gate.js

Or from the backend directory, run:

    node scripts/ncc-quality-gate.js

Requirements: Node.js 20, 21, or 22; existing backend dependencies installed from backend/package-lock.json; and NCC_POSTGRES_URL pointing to a disposable local/test PostgreSQL database. The gate exits before testing if the database URL is missing, so a skipped database integration test cannot be misreported as a pass. No paid service, external AI model, or production account is required. It also rejects non-local database hosts and runs test child processes with a minimal environment that excludes unrelated credentials.

If dependencies are not installed:

    cd backend
    npm ci --ignore-scripts
    node scripts/ncc-quality-gate.js

## PostgreSQL integration test

The PostgreSQL integration test is isolated from production data. Set NCC_POSTGRES_URL to a disposable local/test PostgreSQL database. The test creates a uniquely named temporary schema and drops it after the run. The gate accepts loopback database hosts only; remote and production database URLs are blocked.

Without NCC_POSTGRES_URL, the gate stops before running and reports NOT RUN. GitHub Actions supplies a temporary PostgreSQL 16 service and runs this gate on pull requests changing backend or N-Rendering Power UI files. It does not connect to production.

## What the gate checks

1. A separate Node.js syntax check for every listed NCC route, proof module, test, and N-Rendering Power browser script.
2. NCC card issuance, device enrollment, GitHub App, and N-Internet routes.
3. Real PostgreSQL behavior: transactional issuance, backfill, legacy-card preservation, idempotency, format enforcement, and rollback.
4. NCC identity proof and Google identity proof.
5. Browser card client: non-exportable device key, signed request format, and enrollment-before-card-access ordering.
6. Exact raw-body signing, replay/nonce handling, and fail-closed behavior.
7. N-rendering power routes and security guards.
8. N-Rendering Power Testing & QA dashboard tab, result-state labels, safe command-copy action and responsive layout.

The N-Rendering Power dashboard exposes the Testing & QA tab, the local command, the GitHub Actions results link, and explicit PASS / FAIL / SKIPPED / NOT RUN meanings. It does not execute arbitrary shell commands from the browser.

## Acceptance rules

- Any syntax or test failure fails the gate immediately.
- A skipped PostgreSQL test must be reported as skipped, never as a verified database pass.
- Never use production credentials or production data in tests.
- Do not merge or deploy solely because the test process started. Review the completed GitHub Actions run and logs first.
- Physical Android/browser verification remains a separate release check; automated tests cannot prove compatibility with every device. The iOS Swift build is manual-only (`workflow_dispatch`) because GitHub-hosted macOS runners may consume billable minutes; it is intentionally not started by pull requests under the zero-cost policy.

## Status vocabulary

- PASS — the test actually ran and succeeded.
- FAIL — the test ran and failed.
- SKIPPED — required test infrastructure was not configured; this is not PASS.
- NOT RUN — no test result exists yet.

This gate uses Node's built-in test runner and existing dependencies. It adds no paid testing service or third-party testing package.
