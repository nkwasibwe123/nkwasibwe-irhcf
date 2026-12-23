# Revenue pricing and zero-cost internal-use foundation

This module is a tested policy foundation. It does not charge customers, create subscriptions, verify Flutterwave payments, or transfer funds.

## Default commercial policy
- Customer price = verified internal delivery cost × 5, using integer minor currency units.
- Distributable revenue split = 80% developer / 20% platform by default.
- The split applies only to the distributable amount after applicable taxes, refunds and payment-provider fees. Tax and payment fees are not developer income.
- Marketplace third-party seller commissions remain a separate policy (`COMMERCE_PLATFORM_FEE_BPS`) and must not be silently conflated with the developer/platform split.

Override with:
- `IRHCF_CUSTOMER_PRICE_MULTIPLIER` (integer 1–100; default 5)
- `IRHCF_DEVELOPER_SHARE_BPS` (0–10000; default 8000)
- `IRHCF_PLATFORM_SHARE_BPS` (0–10000; default 2000)

The two share values must add to 10000 basis points or the policy fails closed.

## Internal free-first rule
With `IRHCF_ZERO_COST_MODE` unset or true, internal workloads may use a configured and available local provider, or an external provider explicitly classified as `free_quota` with verified terms, verified remaining quota, and a positive remaining quota.

Paid, unknown, unverified, exhausted, or unavailable providers are blocked. No silent fallback or automatic upgrade is permitted. Setting `IRHCF_ZERO_COST_MODE=false` is an explicit owner-side policy change and should only be made after approving the operating budget.

## What still must be integrated before selling subscriptions
1. Durable usage events with idempotency keys and per-user/service attribution.
2. Atomic wallet/entitlement debits and refunds in PostgreSQL.
3. Plan catalogue, monthly limits, renewal/cancellation lifecycle and customer consent.
4. Flutterwave recurring-payment lifecycle; never trust browser redirects as proof of payment.
5. Reconciliation, invoices/receipts, chargeback/refund handling, and accounting exports.
6. Admin controls and customer-visible usage/pricing disclosures.

Existing Marketplace checkout handles one-time orders; it is not a recurring subscription engine. Existing seller payout administration records external transfers and is not automatic settlement.

## Tests
Run: `node --test backend/core/revenue-pricing.test.js`

## Wallet and usage metering foundation

The `backend/routes/usage-billing.js` module introduces a PostgreSQL wallet, append-only idempotent ledger, usage events, authenticated wallet read endpoint, and internal usage charge function.

- `GET /api/billing/wallet?currency=RWF` reads only the authenticated user's wallet and recent history.
- `chargeUsage()` is an internal server-side function. It applies the configured ×5 pricing policy and atomically records usage, debits the wallet and appends a ledger row.
- Repeated `(user_id, request_id)` events cannot debit twice; insufficient balance rolls back the usage and ledger transaction.
- `creditWalletFromVerifiedPayment()` requires a verified-provider result and deduplicates provider references. It must only be called from a verified payment webhook.

Critical integration rule: AI/media/task handlers must compute internal costs from trusted provider metering and call `chargeUsage()` server-side. Never accept cost or charged amount from a browser. This module does not yet expose a public top-up route and does not claim Flutterwave webhook integration is complete.
