# IRHCF pricing and revenue allocation policy

## Required formula

For every billable service, first obtain a verified direct provider cost in integer
minor currency units. The customer price is:

`customer_price = verified_provider_cost × 5`

The gross amount actually collected is allocated as:

- 20%: service delivery, provider consumption, infrastructure and operating reserve.
- 80%: developer revenue attributable to the IRHCF owner.

The service allocation is rounded to the nearest minor unit; the developer allocation
receives the exact remainder, so the two ledger allocations always equal the collected
gross amount. The quote is not valid when the direct provider cost is unknown or zero.
Free/local services can be offered at zero price only under a separate explicitly
configured free tier; do not invent a provider cost.

## Wallet and ledger integration

The internal `consumePricedService` helper in `backend/routes/usage-billing.js`
calculates the fivefold quote from a server-supplied verified provider cost, debits
the authenticated user's wallet by the quoted amount, and stores the policy version,
provider cost, multiplier, customer price, currency and 20/80 allocation in the same
idempotent `irhcf_credit_ledger` usage entry. The debit and audit record are committed
in one database transaction. Replaying the same usage reference does not debit twice.
The helper rejects zero/unknown costs, unsafe amounts, unsupported currencies and
wallet currency mismatches. Free/local services must not call this helper.

This is a server-side integration primitive, not a blanket charge on every task. It
must only be called after a trusted service adapter has measured/verified its actual
provider cost and before the billable work is accepted. No current provider adapter is
assumed to supply that verified cost, and no public top-up or payment route is enabled.

## Accounting and payment safety

- Store amounts as integer minor units; never use floating-point values for persisted
  money or settlement arithmetic.
- Create the quote before checkout and persist its policy version, provider-cost
  evidence, currency, multiplier and split alongside the order/payment transaction.
- Recalculate neither the quote nor the split after a payment is initiated.
- Mark revenue as collected only after a trusted provider confirmation/webhook has
  been authenticated and reconciled.
- Keep the 20% and 80% amounts as ledger allocations. Do not automatically transfer
  developer funds until the owner has configured and verified a payout destination,
  legal/tax treatment, refund reserve and provider settlement process.
- Payment gateway charges, taxes, refunds, chargebacks and currency conversion must
  be recorded as separate ledger entries. Do not silently subtract them from the
  agreed 20/80 gross allocation.
- Never accept a client-supplied provider cost, price, owner account or allocation.
  Derive these from trusted server-side configuration and provider receipts.
- Require idempotency keys, audit logs, account ownership checks and explicit user
  confirmation before charging or paying out.

## Activation blockers

The pricing module and wallet-debit helper are implemented and covered by CI tests.
The helper is not yet wired into every billable provider adapter or commerce
checkout/settlement route, and it does not make any live payment. Production activation
requires selecting and onboarding a licensed provider for Rwanda (for example, MTN
MoMo or an eligible aggregator), completing merchant verification, configuring
credentials and verified payout details in Render secrets, integrating signed webhooks,
then running a test-mode end-to-end reconciliation. Commerce checkout now fails closed
unless both FLW_ACCOUNT_STATUS=approved and FLW_PAYMENTS_ENABLED=true are explicitly
configured; missing values default to unregistered/disabled. Set those values only
after the provider has approved the merchant and the owner has deliberately authorized
activation. Never put credentials in Git.
