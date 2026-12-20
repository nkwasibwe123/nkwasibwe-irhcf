# IRHCF app purchases and developer wallet

## Intended payment model

App purchases are accounted for with a fixed allocation of the verified amount captured:
- 80% developer revenue, credited to the configured IRHCF developer account.
- 20% service operations fund.

The allocation is computed in integer minor currency units. The service share receives any indivisible minor-unit remainder, so the two ledger entries always add up to the exact captured amount. Example: USD 1,000.00 -> USD 800.00 developer allocation and USD 200.00 service fund.

This rule is for IRHCF app/service purchases. It must not be applied to marketplace seller proceeds, statutory taxes, shipping pass-throughs, refunds, or third-party money held for another party. Refunds and chargebacks must reverse the original ledger entries proportionally and idempotently before funds are treated as withdrawable.

## Current implementation boundary

- `backend/core/developer-revenue-wallet.js` implements the deterministic split, owner identity validation, idempotent revenue-ledger write, schema initialization, and owner-only balance summary endpoint.
- The API route is `GET /api/developer-wallet/summary`; it is available only when the authenticated user ID matches `IRHCF_DEVELOPER_USER_ID`.
- The database schema stores developer revenue and service-fund allocations separately.
- No payment is captured by this module. A trusted payment integration must call `recordDeveloperRevenue` only after verifying the final transaction status, exact amount, currency, merchant identity and provider transaction reference directly with the provider.
- No payout is sent by this module. Wallet destination tokens are stored separately from credentials; a destination must be verified and payout must be explicitly authorized before a provider transfer is enabled.
- The live developer account is not assumed from a display name. The production owner account ID must be explicitly configured and verified before activation.

## 20% service-fund spending and repeat-payment rule

The service share is a prepaid operating reserve for IRHCF itself. It is not a second user wallet and is not a personal balance users can withdraw. Every eligible, provider-verified app purchase adds its exact 20% share to the reserve. Verified, itemized operating expenses (for example hosting, storage, bandwidth or a metered service provider) are posted against that reserve with a unique idempotency key and an audit description.

Before starting a paid operation, the backend must estimate its maximum expected operating cost and call `authorizePaidServiceUsage`. If the reserve covers the estimate, the operation may proceed and its actual cost must later be posted through `recordServiceFundExpense`. Expense posting is transactional, serialized per owner/currency, idempotent and rejects overspending. If the reserve cannot cover the estimate, the operation must not start; the UI should show a clear paywall with the shortfall and available payment methods. A new payment is only credited after provider verification, then the same 80/20 allocation cycle repeats.

Do not repeatedly charge a user automatically. The user must see the price, currency, expected usage and selected payment method, then explicitly approve checkout. If an operation fails before consuming the paid resource, do not post a fictitious expense. If usage is metered, settle against actual provider usage and disclose any limits before checkout. Provider fees, taxes, refunds and chargebacks remain separately accounted for and must not be hidden as service-fund expenses.

The code now provides the operations-fund balance query, idempotent expense posting, a concurrency-safe no-overspend check, and a paid-usage preflight decision. These are backend building blocks only: they are not yet wired into every paid feature, do not trigger checkout, and do not automatically stop or resume all product services. Each paid endpoint still needs to call the preflight before doing billable work and show checkout when it returns `paymentRequired: true`.

## Provider strategy

Use licensed payment providers/aggregators rather than storing card or mobile-money credentials:
- Flutterwave Rwanda advertises local cards and mobile-money collections, and bank/mobile-money transfers for merchant payouts. Its published Rwanda pricing currently lists 3.5% for local wallet/mobile-money collections, 4.8% for local cards, RWF 500 mobile-money transfers and RWF 2,000 bank transfers; VAT and other local taxes are additional. Confirm the signed merchant contract and live account fees before production.
- IremboPay advertises MTN MoMo, Airtel Money, Visa/Mastercard/AmEx, bank transfer, selected bank cash/agent payments and internet/mobile/USSD banking. Merchant API access and eligibility must be confirmed.
- Centrika XentriPay advertises collections and payouts across MTN/Airtel, cards and bank transfers, with partner onboarding and commercial approval.
- Mocard advertises MTN MoMo, Airtel Money, cards and bank transfer for selected merchants.

Do not advertise every payment method as available until the selected merchant account, currency, country, collection API and payout API have been tested. Provider outages and user eligibility may make individual methods temporarily unavailable.

## Security and accounting controls required before live payments

1. Keep all provider secrets server-side in the host secret manager. Never send them to the browser or commit them to Git.
2. Use provider-hosted checkout or tokenized payment forms; never store PAN, CVV, PIN, MoMo PIN or one-time passcodes.
3. Verify webhook signatures and independently fetch transaction details from the provider. Check amount, currency, transaction reference, merchant account and final success status.
4. Enforce idempotency for checkout, webhook processing, ledger allocation, refund and payout.
5. Use a double-entry ledger and immutable audit trail; reconcile provider settlements daily.
6. Keep funds held until settlement is confirmed and refund/chargeback exposure is assessed. Do not treat a pending payment as money received.
7. Require verified developer identity, verified payout destination, MFA/step-up confirmation and explicit approval for withdrawals or destination changes.
8. Apply per-user limits, velocity checks, fraud monitoring, role-based access, least privilege, TLS, encrypted sensitive destination tokens, and audit alerts.
9. Make processing fees, VAT, FX conversion, refund rules and payout charges visible before checkout. The 80/20 ledger allocation is not a promise that the developer's net bank credit will equal 80% after external fees, taxes, refunds and chargebacks.
10. Obtain legal/accounting review and confirm applicable National Bank of Rwanda requirements before operating a stored-value wallet or holding customer funds. Use a licensed provider for custody and settlement unless IRHCF has the required authorization.

## Activation requirements

Do not enable live collection or payouts until:
- the correct developer account ID is confirmed and configured as `IRHCF_DEVELOPER_USER_ID`;
- the merchant account is approved by the chosen provider;
- collection and payout credentials are configured as host secrets;
- provider sandbox tests, webhook signature tests, reconciliation tests, refund tests and payout tests pass;
- legal/compliance review and fees are documented.

The present code is a ledger foundation and owner-only balance endpoint, not a live payment gateway or a cash-holding wallet.


## Customer usage allowance and hosted checkout foundation

- `backend/core/customer-usage-wallet.js` keeps each customer's purchased usage credits separate from the developer wallet and the 20% internal service reserve.
- Verified purchase grants and usage debits are idempotent. Debits are atomic and reject an insufficient balance; usage percentages are computed with integer arithmetic.
- `GET /api/billing/usage` returns only the authenticated customer's allowance. The header battery displays only that server-confirmed balance; no local or demo percentage is used.
- `GET /api/billing/packages` and `POST /api/billing/checkout` provide Flutterwave-hosted checkout for packages configured in the server-only `IRHCF_USAGE_PACKAGES_JSON` setting. The browser never receives provider credentials or the 80/20 split.
- `POST /api/billing/webhook/flutterwave` validates the configured webhook hash, independently verifies the transaction with Flutterwave, checks exact amount/currency/reference, then records the 80/20 app-purchase allocation and grants the customer's usage credits. Repeated notifications are idempotent.
- The customer paywall exposes only package price, currency and usage credits. It does not show developer/service-fund accounting.

Example server-only package configuration (amounts are integer minor units; units are internal usage credits):

```json
[
  {"id":"starter","label":"Starter","amountMinor":10000,"currency":"RWF","units":1000},
  {"id":"plus","label":"Plus","amountMinor":25000,"currency":"RWF","units":3000}
]
```

Do not apply example prices or credit quantities without choosing and approving the real commercial price/cost schedule. The package list is empty when this setting is absent or invalid. Checkout also remains disabled until the developer account ID, Flutterwave secret, webhook hash, redirect URL and verified customer email are configured.

## Remaining activation and integration work

- No production package prices or usage-credit conversion have been approved or configured.
- The currently checked Render configuration did not include `IRHCF_DEVELOPER_USER_ID`; do not enable checkout until the owner account ID is confirmed.
- Customer credits are not yet debited by every paid feature endpoint. Each paid image, audio, video, research, software and other metered operation must calculate its approved unit cost and call `consumeCustomerUsageCredits` before starting billable work, using a stable per-operation idempotency key.
- The internal 20% service reserve preflight and expense ledger are implemented as building blocks but are not yet wired to all provider calls or hosting/storage invoices. Operations must be stopped when the reserve cannot cover the next estimated expense.
- Refund and chargeback reversal, provider settlement reconciliation, developer wallet destination verification and payout execution are not implemented. No money has been moved.
- The PR remains a draft and is not deployed to Render or merged into `main`. GitHub CI must pass on the latest commit before review; production activation additionally requires provider sandbox tests and compliance review.
