# IRHCF Credits wallet, plans and payment settlement

## Payment allocation

For every server-verified successful purchase, the backend stores integer minor currency units and allocates:
- 20% to the user's currency-specific service-credit wallet.
- The exact remaining 80% to the developer revenue accrual ledger.

The credit share is floored to an integer minor unit; the developer share receives the exact remainder. Example: 10,000 RWF -> 2,000 RWF in the user's wallet and 8,000 RWF accrued to developer revenue. Processor fees, taxes, refunds and disputes are separate and must be reconciled; they are not silently deducted from either share.

The same split applies to a plan purchase. A verified plan purchase also activates the time-limited subscription entitlement captured in the immutable checkout intent.

## Routes

- `GET /api/credits/status`: readiness and safety state.
- `GET /api/credits/wallet`: authenticated currency-specific balances.
- `GET /api/credits/ledger`: authenticated credit activity history.
- `GET /api/credits/plans`: active plan catalogue.
- `POST /api/credits/plans`: create a plan; requires an authenticated user ID in `COMMERCE_ADMIN_USER_IDS`.
- `PATCH /api/credits/plans/:planId`: activate/deactivate a plan; same admin requirement.
- `POST /api/credits/checkout`: authenticated service-credit or plan checkout. Credit purchases supply amount/currency; plan purchases supply only plan ID, and the server obtains price/currency/duration from the plan catalogue.
- `GET /api/credits/refunds`: authenticated user's refund history.
- `POST /api/credits/refunds`: admin-only, sandbox-only full refund. It reserves the original user-credit allocation before calling Flutterwave; partial refunds are intentionally unsupported.
- `POST /api/credits/refunds/webhook/flutterwave`: refund notification endpoint. It checks the webhook hash and fetches the refund from Flutterwave before updating ledgers.
- `GET /api/credits/subscriptions`: authenticated subscription history and active entitlements.
- `POST /api/credits/subscriptions/:subscriptionId/cancel`: cancel an active subscription.
- Flutterwave webhook: use the existing shared `POST /api/commerce/webhook/flutterwave`. It validates the webhook hash, verifies the transaction server-to-server, then dispatches Market orders and credit/plan purchases by server-generated transaction reference. Do not replace the existing Market webhook URL with a second endpoint.

## Safety requirements

- Checkout is disabled by default. It requires BOTH `IRHCF_CREDITS_CHECKOUT_ENABLED=true` and `IRHCF_CREDITS_CHECKOUT_MODE=sandbox`, a Flutterwave test secret beginning `FLWSECK_TEST-`, `FLW_SECRET_HASH`, and an HTTPS `FLW_REDIRECT_URL`.
- The code rejects live Flutterwave keys. Use only a dedicated sandbox database and test credentials. Do not enable sandbox flags in production and do not accept live payments from this draft.
- Never trust browser-supplied payment amount, currency, user ID, share percentages, provider status, or plan price. The checkout intent is written server-side before redirect and the webhook verifies exact transaction ID, tx_ref, amount, currency and success state.
- Repeated webhooks are idempotent. A conflicting transaction replay fails closed.
- Wallet settlement records payment, wallet credit, user ledger and developer revenue in a PostgreSQL transaction. Plan entitlement activation is idempotent by payment ID and only follows verified settlement.
- A full credit refund is finalized only after a server-verified final disbursement status (completed-bank-transfer, completed-momo, completed-mpgs, completed-offline, completed-preauth). Flutterwave's completed status means refund initiated/pending disbursement, not proof the customer received funds.
- Refund allocations are reserved against concurrent spending while status is initiating, pending, processing or manual review. Uncertain provider outcomes are not retried automatically. If the user already spent the original credit allocation, automatic refund is blocked for manual recovery; wallets never go negative.
- Plan renewals are manual. Automatic renewal is NOT available; no recurring charge is made. Do not imply otherwise until provider mandates/tokenization, explicit user consent, cancellation and retry handling are implemented and tested.
- The 80% developer share is an accrual only. It is not a bank or Mobile Money payout. Provider fee/tax and payout reconciliation remain required before production.
- Chargeback intake, evidence submission/acceptance, dispute deadline tracking and chargeback accounting are not implemented. Flutterwave chargeback webhooks require provider-side enablement/request; disputes need human review.

## Wallet spending and AI budget

`debitCredits` is an atomic, idempotent debit primitive. It requires a stable service-usage reference and a server-calculated price; it must never accept a client-supplied price as authority. It is not yet wired to billable AI/media/provider execution, because service price schedules and usage metering must be completed first.

The AI/API monthly budget remains 0 RWF. Wallet balance does not authorize paid OpenAI, Gemini, Groq or other provider calls and cannot bypass the separate AI provider spending guard and usage ledger.

## Currency

The allowlist is RWF, USD, EUR, GBP, UGX, KES, TZS, NGN and ZAR. Each wallet is denominated in exactly one currency. No implicit FX conversion is performed. RWF and UGX use zero decimal places in the checkout conversion; other supported currencies use two decimal places.

## Database setup

Run `ensureCreditsSchema(pool)` after the `users` table exists, then `ensureCreditsPurchaseSchema(pool)`. Both are additive and safe to run repeatedly. PostgreSQL integration tests cover the credit purchase, shared Flutterwave webhook, replay/mismatch handling, wallet debit concurrency, plan checkout and subscription activation.

## Not production-ready yet

Before production: complete a real Flutterwave sandbox round-trip and reconcile provider dashboard/webhook/database ledgers; implement chargeback intake and accounting, processor fees/taxes and payout reconciliation; connect debits only to server-priced billable services; and complete Android/mobile browser payment-return tests. Keep the PR draft and do not merge or deploy until all evidence is complete.
