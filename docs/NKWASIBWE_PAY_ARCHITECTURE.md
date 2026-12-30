# Nkwasibwe Pay: staged architecture

## Current implementation boundary

Nkwasibwe Pay begins as a provider-neutral payment core and an isolated sandbox simulator. The simulator is not a payment processor, wallet, bank, mobile-money service, escrow service, or money transmitter. It never contacts a financial network and never collects, stores, transfers, or pays out real funds.

The sandbox is opt-in with `IRHCF_PAY_SIMULATOR_ENABLED=true` and is forcibly disabled when `NODE_ENV=production`. It writes only to `nkwasibwe_pay_simulations`, not the real financial ledger. It requires authenticated users, explicit sandbox acknowledgement, validated integer minor-unit amounts, and an idempotency key.

## Allocation model

For a simulated amount (A), the developer share is `floor(A * 80 / 100)`; the service-fund share is the exact remainder `A - developerShare`. This deterministic rule ensures the two simulated allocations always reconcile exactly to the simulated total, including odd minor-unit amounts. This is a ledger simulation only and does not represent an actual payout instruction.

## Security controls

- Authenticated API routes and per-user ownership checks.
- Simulator disabled by default and always disabled in production.
- No payment credentials, secrets, webhook, bank connection, or mobile-money API calls.
- Strong idempotency key required; reuse with different simulation details is rejected.
- Simulation writes and history reads use the platform rate-limit store; history is scoped to the authenticated user and has bounded pagination.
- Positive safe integer amount in minor units with a hard sandbox ceiling.
- Currency and outcome allowlists.
- Separate sandbox database table with an explicit no-money-movement marker.
- No writes to the real financial transaction ledger.

## Work required before real payments

A real payment service cannot be enabled by implementing checkout screens alone. The operator must select the legal operating model and jurisdiction, confirm BNR licensing/authorization requirements in Rwanda (and any other applicable regulator), establish a licensed bank/mobile-money/payment-service-provider relationship or obtain the required authorization, complete KYC/AML, sanctions, consumer-protection, privacy, security, safeguarding, dispute, refund, reconciliation and audit controls, and obtain written approval before production activation.

## Sandbox API

- `GET /api/payments/nkwasibwe-pay/status` — authenticated capability status; explicitly reports real payments and payouts as disabled.
- `POST /api/payments/nkwasibwe-pay/simulate` — authenticated, acknowledged, rate-limited simulation with per-user idempotency.
- `GET /api/payments/nkwasibwe-pay/simulations?limit=20&offset=0` — authenticated, rate-limited history, restricted to the current user, with `limit` capped at 100.
- `GET /api/payments/nkwasibwe-pay/simulations/:id` — authenticated lookup restricted to the current user.

All responses are marked as sandbox-only and `realMoneyMoved: false`. The simulation table is not an accounting ledger and must never be used as proof of settlement.

The next technical phases, once legally and commercially approved, are:
1. Provider adapter interface and certified sandbox adapters for licensed partners.
2. Signed callback/webhook verification and independent transaction status reconciliation.
3. Double-entry accounting ledger, immutable journal and settlement reconciliation.
4. Refund, dispute, reversal, chargeback and payout workflows.
5. KYC/KYB and beneficiary-account verification integration.
6. Risk scoring, rate limits, fraud monitoring, audit trails and incident response.
7. Independent security assessment and operational readiness review.

No real-money movement, paid infrastructure, paid API, production deployment or provider onboarding is authorized by this implementation.
