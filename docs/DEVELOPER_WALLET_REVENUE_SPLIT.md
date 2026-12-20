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
