# Nkwasibwe IRHCF — staging payment verification runbook

This runbook is for the isolated Render staging service only. Never copy production Flutterwave credentials into staging, and never enable live payments for this test.

## Staging resources

- Web service: `nkwasibwe-irhcf-staging`
- URL: `https://nkwasibwe-irhcf-staging.onrender.com`
- Database: `nkwasibwe-irhcf-staging-db` (PostgreSQL 18, Render Free)
- Blueprint: `render.staging.yaml`
- The staging database is temporary: Render Free Postgres expires 30 days after creation. Export any test evidence before expiry; do not upgrade it automatically.

## Default safety state

The Blueprint intentionally sets:
- `IRHCF_ZERO_COST_MODE=true`
- `IRHCF_AI_MONTHLY_BUDGET_RWF=0`
- `IRHCF_CREDITS_CHECKOUT_ENABLED=false`
- `IRHCF_CREDITS_CHECKOUT_MODE=sandbox`
- `IRHCF_SANDBOX_EXECUTION_ENABLED=false`
- `IRHCF_AUTONOMOUS_BUILD_ENABLED=false`
- Billable provider and sandbox usage disabled

No production database or Flutterwave secret is linked to this service.

## Enable a sandbox-only payment test

Only after dedicated Flutterwave **test-mode** credentials are available:

1. In Render Dashboard, open the staging service's Environment page.
2. Add the following values using the Flutterwave test-mode dashboard. Keep secret values in Render; do not put them in Git, issue comments, chat, or client-side code:
   - `FLW_SECRET_KEY`: test secret key only; the backend requires the `FLWSECK_TEST-` prefix.
   - `FLW_SECRET_HASH`: the webhook verification hash configured for this test integration.
   - `FLW_REDIRECT_URL`: `https://nkwasibwe-irhcf-staging.onrender.com/`
3. Change only the staging service's `IRHCF_CREDITS_CHECKOUT_ENABLED` to `true`; keep `IRHCF_CREDITS_CHECKOUT_MODE=sandbox`.
4. Configure Flutterwave test-mode payment webhook to:
   `https://nkwasibwe-irhcf-staging.onrender.com/api/credits/webhook/flutterwave`
5. Configure the separate refund webhook (if enabled for the test account) to:
   `https://nkwasibwe-irhcf-staging.onrender.com/api/credits/refunds/webhook/flutterwave`
6. Redeploy/restart staging, then check:
   `GET https://nkwasibwe-irhcf-staging.onrender.com/api/credits/status`
   Expected: `creditCheckoutAvailable=true`, `livePaymentsEnabled=false`, and allocation of 20% credits / 80% developer revenue.
7. Run a small Flutterwave test-mode checkout. Verify the provider-side transaction, signed webhook, server-to-server transaction verification, wallet ledger, developer revenue ledger, and idempotent webhook retry.
8. Test a full refund only after a successful test payment. Confirm the refund's final disbursement status from Flutterwave before expecting wallet and developer-ledger reversals. A merely initiated/pending refund must not be treated as paid to the customer.

## Required stop conditions

- If the key does not start with `FLWSECK_TEST-`, checkout must remain disabled.
- If webhook hash, HTTPS redirect URL, or test credentials are missing, checkout must remain disabled.
- Never use a live Flutterwave key or a production webhook URL here.
- Never use production database credentials or production customer records.
- Do not enable automatic recurring billing; it is not implemented.
- If a provider response is uncertain, keep the refund in manual review and reconcile in Flutterwave rather than retrying blindly.
- Keep AI/API spend at 0 RWF. Payment testing must not authorize paid AI-provider usage.

## Remaining verification outside code CI

- Real Flutterwave sandbox payment and refund round-trip (requires the account owner's test credentials and webhook setup).
- Chargeback webhook/case workflow (Flutterwave enables chargeback webhooks on request; this is not implemented by this PR).
- Android end-to-end verification and payout/fee/tax reconciliation.
