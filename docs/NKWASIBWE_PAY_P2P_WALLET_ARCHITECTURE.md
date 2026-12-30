# Nkwasibwe Pay P2P Wallet — Architecture and Release Gates

## Product commitment

Every eligible Nkwasibwe IRHCF account should eventually be able to send money to another verified user and let the recipient receive the exact amount. The target customer fee for an eligible person-to-person transfer is **RWF 0**: no deduction from the sender's amount and no deduction from the recipient's amount.

This is a product target, not a claim that live transfers are currently available. The app must not advertise or expose live money movement until the legal, partner, funding, security, and operational gates below are met.

## Non-negotiable boundaries

- The current Nkwasibwe Pay implementation is a sandbox simulator only. It does not hold balances, collect funds, transfer money, or pay out.
- Do not treat a database balance as cash or as proof of settlement.
- Do not issue redeemable e-money, accept deposits, custody customer funds, or provide remittance/payment services unless the required BNR authorization is in place.
- Prefer a licensed bank, mobile-money operator, or licensed payment-service provider as the regulated money-holding and settlement partner. Confirm the precise partner permissions and contract scope before integration.
- Nkwasibwe's customer transfer fee target is zero. If a partner charges a transaction fee, Nkwasibwe must fund it under an approved, sustainable subsidy arrangement; otherwise disable that route. Never silently deduct the fee from the transfer amount or recipient.
- Do not promise free cash-in, cash-out, bank withdrawals, cross-network transfers, or international remittance until each route's provider tariffs and contracts have been verified. The zero-fee promise initially applies only to explicitly eligible P2P routes.
- Development remains zero-cost. No paid provider, API, infrastructure, license, deployment, or test transaction may be activated without the owner's explicit prior approval.
- Keep P2P customer funds and accounting separate from premium AI task pricing, developer revenue, and Service Fund allocations.

## User experience target

1. Sender chooses a verified recipient using a unique username, QR code, or verified phone number. Do not expose private account data during recipient lookup.
2. Show the recipient's verified display name and a masked identifier before confirmation.
3. Sender enters the amount and optional note.
4. Show a clear confirmation screen: amount sent, recipient receives exactly the same amount, Nkwasibwe transfer fee RWF 0, and any separately applicable external cash-out/partner fee if relevant.
5. Require a transaction PIN or equivalent step-up authentication; use device/session risk checks and MFA for sensitive actions.
6. Create a pending transfer with a unique idempotency key. Never report success until the regulated partner confirms final settlement, or an authorized internal ledger transfer is atomically committed against fully backed safeguarded funds.
7. Notify both parties and provide a durable receipt and transaction reference.
8. Allow users to view status, statements, and support/dispute options.

## Accounting and consistency

- Use an append-only, double-entry ledger with integer minor units and explicit currency.
- Every transfer must balance exactly: sender debit equals recipient credit plus any separately recorded partner/platform costs. For the zero-fee route, recipient credit must equal sender debit.
- Never use floating-point arithmetic for money.
- Enforce idempotency at the API and ledger layers. A repeated request must not create a second transfer.
- Use atomic database transactions and row-level locking or equivalent concurrency controls to prevent double-spend.
- Model states explicitly: created, pending, settled, failed, reversed, and disputed. State transitions must be constrained and auditable.
- Verify provider webhook signatures, timestamps, replay protection, event identity, and transaction amount/currency/recipient before posting settlement.
- Reconcile internal ledger entries against partner statements and settlement reports. Do not equate a successful API response with final settlement.
- Refunds, reversals, chargebacks, fees, and adjustments must use compensating ledger entries; never rewrite historical entries.
- Keep customer wallet liability, safeguarded funds, platform subsidy expense, partner fees, and premium-task Service Fund/developer allocations in distinct accounts.

## Security, compliance, and customer protection

Before any live launch, obtain qualified Rwanda regulatory advice and written confirmation from BNR about the required license category, approval, or partner arrangement. Review the National Bank of Rwanda Payment System Law and Regulation Governing Payment Service Providers.

Required controls include:
- Customer identity verification and risk-based KYC/KYB as required by the regulated partner and law.
- AML/CFT screening, transaction monitoring, sanctions screening, suspicious-activity escalation, and records retention.
- Transaction limits, velocity controls, device/session risk checks, account takeover protection, and fraud monitoring.
- Strong authentication, PIN hashing with a modern password-hashing function, rate limiting, secure recovery, and no PIN/OTP logging.
- Encryption in transit and at rest, least-privilege access, secret rotation, audit trails, incident response, backups, and tested recovery.
- Clear terms, privacy notices, complaints handling, mistaken-transfer and fraud procedures, and customer support.
- Independent security review and operational readiness testing.

## Zero-fee funding model

A zero-fee customer experience is only sustainable if the cost is paid by a disclosed and approved source, such as a contracted partner subsidy, sponsor, or Nkwasibwe operating budget. Before launch, model per-route provider costs, fraud losses, support, taxes, settlement, and safeguarding costs. The platform must not create an unfunded promise or quietly cross-subsidize P2P with customer balances.

If approved subsidy funds are unavailable or a partner tariff changes, pause the affected route rather than charge users unexpectedly.

## Delivery sequence

1. **Design and sandbox:** document data model, ledger invariants, API contract, threat model, and test-only transfer simulations. No real balances or money movement.
2. **Partner and regulatory validation:** confirm BNR route, licensed partner, product approval, safeguarding, KYC/AML responsibilities, tariffs, settlement, reversals, and support obligations.
3. **Secure integration:** implement partner adapter, signed webhooks, double-entry ledger, idempotency, reconciliation, limits, and audit trail. Use only authorized test credentials.
4. **Independent verification:** security review, penetration testing, financial reconciliation tests, failure/retry tests, and operational drills.
5. **Controlled launch:** only after written approvals and explicit owner approval; enable limited cohorts and limits, monitor continuously, and retain a kill switch.

## Current status

- P2P live transfers: **not implemented / disabled**.
- Customer cash balances: **not implemented**.
- Live deposits, withdrawals, cash-out, and payouts: **not enabled**.
- Current simulator: test-only; never proof of payment or settlement.
- No paid integrations, real transactions, production changes, or secrets are authorized by this document.
