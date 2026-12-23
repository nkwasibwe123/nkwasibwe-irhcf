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
