# IRHCF credits and payment foundation

This module provides the additive PostgreSQL foundation for the in-app **Buy Credits** wallet and the 20/80 payment allocation.

## Allocation contract

For every server-verified successful payment, amounts are stored as integer minor currency units. 20% (2,000 basis points) is credited to the user's currency-specific service wallet; the remaining amount is accrued to the developer revenue ledger. Integer flooring is used for the credit share and the exact remainder goes to the developer, so the two entries always sum to the verified gross payment. For example, 10,000 RWF allocates 2,000 RWF of service value and 8,000 RWF developer revenue.

Payment processor charges, taxes, refunds and disputes are NOT silently deducted or misrepresented as either share. The current ledger records gross allocation; net settlement must be reconciled separately before payouts or financial reporting.

## Safety boundary

- `applyVerifiedCreditPayment` is a database settlement primitive, not a public endpoint.
- It must only be called after the Flutterwave server-to-server verification flow validates provider status, transaction ID, transaction reference, exact amount, exact currency, and the pending order's user ownership.
- Unique provider transaction ID, tx_ref, and ledger reference constraints make repeated webhook delivery idempotent. A conflicting replay fails closed.
- Wallet update, payment record, user credit ledger entry, and developer revenue entry are one PostgreSQL transaction.
- Never trust amount, currency, user ID, share percentages, or payment status supplied by the browser.
- This foundation does not yet create a checkout route, credit spending endpoint, subscription catalogue, upgrade renewal/cancellation flow, provider FX conversion, automated developer payout, or production UI. Those must be implemented and tested before launch.
- Do not enable paid AI provider calls from wallet balance alone. AI usage must separately reserve and settle verified provider costs through the AI usage ledger, with a hard spending cap.

## Currency

The initial allowlist matches the existing commerce currencies: RWF, USD, EUR, GBP, UGX, KES, TZS, NGN and ZAR. Each wallet is denominated in exactly one currency. There is no implicit FX conversion. Checkout must charge and credit the same currency shown to the user.

## Schema

Call `ensureCreditsSchema(pool)` during database startup after the `users` table exists. It is additive and safe to run repeatedly.
