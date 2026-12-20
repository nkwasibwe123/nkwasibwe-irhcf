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

## Provider classification and charging boundary

The current repository integration has these charging classifications:

| Service path | Execution type | Current charging rule |
| --- | --- | --- |
| whisper.cpp local transcription | Local binary + local model; FFmpeg normalization | No provider charge. Do not debit the wallet. Hosting/CPU is an operator cost, not a measured per-request provider receipt. |
| FFmpeg video/audio editing | Local server process | No provider charge. Do not debit the wallet. Hosting/CPU is an operator cost. |
| Configured local LLM endpoint | Self-hosted/private endpoint | No third-party provider charge by default. Do not debit unless a separately metered, verified billable infrastructure contract is added. |
| OpenAI text generation | External API | Potentially billable, but the current adapter does not expose a verified per-request monetary cost. Do not debit. |
| Gemini text generation | External API | Potentially billable, but the current adapter does not expose a verified per-request monetary cost. Do not debit. |
| Groq text generation | External API | Potentially billable, but the current adapter does not expose a verified per-request monetary cost. Do not debit. |
| Image/speech/video/music external providers | Provider-dependent | Do not debit until the actual execution path returns or retrieves a trusted provider receipt/usage record and a server-side rate card converts it into integer minor units. |

This classification is deliberately conservative. Provider availability or the presence of an API key is not proof that a request incurred a particular cost. Token counts alone are not a monetary cost unless paired with the exact model, applicable dated rate card, billing currency, and any provider-specific rounding/minimum rules. Client-supplied prices, model names, token counts, and usage claims are never trusted.

## Requirements before enabling a provider charge

A provider adapter may call `consumePricedService` only after all of the following are true:

1. The server selected the provider and model; the client cannot choose the price or provider-cost amount.
2. The provider response or authenticated provider usage endpoint supplies usage evidence tied to this exact request.
3. A versioned server-side rate card maps that evidence to a positive integer `providerCostMinor` in the wallet currency. If the provider bills in another currency, use a documented, timestamped FX conversion and record the source/rate.
4. The quote is shown to the user and explicit authorization is captured before billable execution. A wallet balance alone is not consent to spend.
5. A stable request reference is used for idempotency, and the provider call is not repeated after a successful debit unless the retry is independently idempotent.
6. If the provider fails after a debit, the system records a refund against the exact original usage entry; it must not create an unrelated credit.
7. The ledger stores the provider, model, usage evidence identifier, rate-card version, conversion evidence where relevant, and the pricing allocation. Secrets and raw credentials are excluded.

Until those conditions are implemented and tested end-to-end, the safe behavior is to leave remote provider execution unmetered by this wallet helper or disable the paid route. Do not estimate costs and do not silently charge.

