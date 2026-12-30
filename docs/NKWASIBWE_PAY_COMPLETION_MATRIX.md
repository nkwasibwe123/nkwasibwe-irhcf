# Nkwasibwe Pay — completion and release matrix

Last reviewed: 2026-12-30

This matrix is the source of truth for what exists, what is only a sandbox/test path, and what must be completed before real-money operation. A passing CI workflow is not proof of PSP settlement or production readiness.

## Implemented in the current Nkwasibwe Pay PR stack

| Capability | Current state | Boundary |
|---|---|---|
| Provider-neutral sandbox simulation | Implemented in PR #610 | No provider request and no real funds |
| Sandbox-only 80/20 split | Implemented | Integer minor-unit arithmetic; deterministic remainder |
| Explicit sandbox acknowledgement | Implemented | Required per simulation |
| Per-user idempotency | Implemented | Same key with changed details is rejected |
| User-owned simulation history/details | Implemented | Authenticated and ownership-scoped |
| Rate limits and bounded pagination | Implemented | Uses injected platform rate-limit guard |
| Production fail-closed simulator | Implemented | Simulator is disabled in production |
| Flutterwave test-only adapter | Implemented in stacked PR #609 | Requires valid Test Mode credentials and same-merchant test subaccount |
| Provider-side transaction verification | Implemented in PR #609 | Test adapter only; browser redirect is not payment proof |
| Test webhook signature validation | Implemented in PR #609 | Test secret hash required |
| Hosted test checkout | Implemented in PR #609 | Trusted metering and frontend quote/confirmation are still not connected |

## Existing work that must be reconciled before adding another wallet or ledger

Draft PRs #497 and #498 contain a separate credits-wallet/payment implementation, including wallet and ledger tables, verified checkout settlement, plan subscriptions, and a sandbox refund workflow. That code must be reviewed and consolidated into one canonical payment and accounting model. Do not run two independent balances, checkout-intent systems, or settlement ledgers in production.

## Required product and security capabilities before a real-money release

| Capability | Required completion |
|---|---|
| Trusted pricing | Server-side task metering, cost evidence, currency conversion policy, 5× quote, immutable quote snapshot |
| User consent | Show exact amount, currency, purpose, split, provider fees/taxes where known; explicit confirmation before checkout |
| Checkout | Authenticated provider session, immutable transaction reference, expiry, retry-safe idempotency |
| Payment verification | Signed webhook, server-to-server verification, amount/currency/reference/customer matching, replay protection |
| Settlement | Atomic double-entry journal, unique provider transaction IDs, immutable audit events, reconciliation against provider statements |
| Wallet/credits | One canonical currency-aware wallet, atomic debit/credit, no negative balance, reserved-credit handling |
| Refunds | User request, policy checks, authorized review, provider refund, verified final status, idempotent ledger reversal |
| Disputes/chargebacks | Intake, evidence, deadlines, provider callbacks, reserve/reversal accounting, human review and audit |
| Subscriptions/plans | Entitlements, expiry, cancellation, explicit renewal consent; recurring billing remains off until mandate and retries are approved |
| Developer/service-fund allocation | 80/20 ledger accrual, fee/tax treatment, reconciliation, beneficiary ownership checks; no payout claim without provider confirmation |
| Payouts | KYB/KYC, verified destination, approval workflow, limits, sanctions/risk checks, provider status verification and reconciliation |
| Receipts/history | User-scoped receipts and transaction history with provider references and clear pending/failed/refunded states |
| Admin operations | Least-privilege roles, maker-checker approval for sensitive actions, audit log, manual reconciliation tools |
| Fraud and abuse | Velocity limits, anomaly signals, duplicate detection, account/device risk controls, safe holds and escalation |
| Security | Secret isolation/rotation, TLS, webhook timing-safe comparison, request validation, CSRF/origin policy as applicable, access controls, redacted logs, dependency scanning, penetration review |
| Privacy/compliance | Data minimization, retention/deletion policy, consent, KYC/AML/sanctions obligations, consumer disclosures, incident response |
| Reliability | Timeouts, retry policy, dead-letter/manual recovery, idempotent jobs, monitoring and alerting, backup/restore drills |
| Mobile UX | Responsive checkout, accessible errors, return-state recovery, no trust in query-string success flags |
| Cost policy | No paid service/API/compute/deployment during development without explicit approval; ordinary chat remains free; premium tasks require priced opt-in |

## Release gates

1. Reconcile PRs #497/#498 with the Nkwasibwe Pay stack and choose one canonical wallet, checkout, provider, and ledger implementation.
2. Wire trusted server-side task metering into immutable quotes; never accept a browser-supplied service cost.
3. Finish and test all user-facing quote, consent, checkout, receipt, refund and support flows.
4. Run end-to-end tests in a dedicated provider Test Mode account, including duplicate/replayed webhooks, amount/currency mismatch, failed/pending payments, refund lifecycle, and reconciliation.
5. Obtain written legal/compliance confirmation for the Rwanda operating model and any required BNR authorization, and complete provider onboarding and KYC/KYB.
6. Complete independent security review and production operational readiness.
7. Only then consider live provider credentials and production activation, with explicit operator approval.

## Non-negotiable safety rules

- Never commit secrets or ask users to paste secrets into chat.
- Never accept a payment as successful based only on a browser redirect or client-supplied status.
- Never create a payout from a simulation or an unverified ledger balance.
- Never mark a refund complete until the provider's final disbursement state is independently verified.
- Never enable live payments, paid infrastructure, or production deployment without explicit approval.
- The simulator is not a wallet, licensed PSP, bank, escrow service, or proof of settlement.
