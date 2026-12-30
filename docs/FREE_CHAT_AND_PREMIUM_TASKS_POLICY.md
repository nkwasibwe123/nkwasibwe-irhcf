# Free Chat and Premium Task Policy

## Product promise

Nkwasibwe IRHCF separates the platform owner's build budget from the end user's product access.

- **Building/development:** owner infrastructure and development spend target is **0 RWF**. Use existing free tiers and already-available resources. Do not enable a paid plan, provision a billable resource, make a billable provider request, or incur a fee without the owner's explicit prior approval.
- **After launch:** ordinary chat is a free product feature. Users must not be asked to subscribe, upgrade, buy credits, or pay merely to chat, ask questions, write, summarize, translate, or get explanations.
- **Premium:** a user may pay only for a clearly identified heavy task or premium capability they deliberately choose, such as advanced multi-agent work, high-compute code execution, video generation, or extended storage. A premium feature must never be silently substituted for an ordinary free-chat request.

## Free Chat rules

1. Keep general conversation, everyday Q&A, writing, rewriting, summarization, translation, and explanations in the free tier.
2. Do not show an upgrade wall or payment prompt for these ordinary chat actions.
3. Route free chat only to a local model or a provider whose free quota, current terms, and availability have been explicitly verified.
4. Fail over between eligible free providers when one is unavailable or rate-limited. Respect provider cooldowns and quota limits.
5. Never silently fail over to a paid provider, even if a paid API key is configured.
6. If all verified free capacity is exhausted, return an honest temporary-unavailability message and a retry option. Do not claim that the user must upgrade to restore ordinary chat, and do not pretend a template response is a full AI answer.
7. Free entitlement does not mean unlimited provider capacity or guaranteed uptime. Provider free quotas may be rate-limited or withdrawn; the platform must communicate that limitation honestly while preserving the no-payment requirement for ordinary chat.

## Automatic premium pricing and 80/20 allocation

The owner's clarified commercial rule is:

- Estimate the full direct cost of the requested premium service before starting it.
- The **quoted user price is five times (5×) that estimated service cost**.
- From the successfully collected gross amount, allocate **80% to the platform developer/owner (Nkwasibwe IRHCF)** and **20% to the service fund**, reserved for the service's operating costs and delivery.
- Example: if the cost basis is 1,000 RWF, the quote is 5,000 RWF; the owner allocation is 4,000 RWF and the service-fund allocation is 1,000 RWF.
- The cost basis must state what it includes: provider compute/API usage, storage or execution resources, payment processing fees, currency conversion, and applicable taxes/levies where known. If fees are not included or cannot be estimated reliably, disclose them separately and do not promise that the 20% reserve fully covers them.
- Store money as integer minor units and use deterministic rounding rules. The two allocations must sum exactly to the collected amount; assign any rounding remainder by a documented rule.
- Show the user the service, cost basis, 5× price, currency, what is included, limits, and the 80/20 allocation before asking for confirmation.
- Never use an unverified estimate as a final charge. If expected cost or scope changes beyond the accepted quote, pause and request a new quote confirmation before additional work or charges.
- Do not collect money or begin premium execution until the quote is confirmed and payment is verified. A failed, pending, duplicated, or unverifiable payment must not start a paid task.
- The 80/20 allocation is a ledger rule first. Actual automatic payouts to bank/mobile-money accounts require a verified, legally supported payment-provider split/settlement capability, verified recipient accounts, reconciliation, and explicit owner approval. Do not assume the payment processor supports split payouts.
- The 20% service fund is not permission to spend beyond the verified funds available. Stop or request a newly confirmed quote if the service cannot be delivered within its funded budget.

## Usage forecasts and upgrade guidance

- Show each user a transparent estimate of their expected spend per day, week, month, and year, based on their selected plan, expected task volume, and actual measured task costs. Label projections as estimates, not guaranteed bills.
- Also show actual spend, remaining prepaid balance/credits, completed tasks, and any pending reservations separately.
- Before a user selects a task that exceeds their available balance or current plan, explain what capability is unavailable, why the upgrade is relevant, the additional limits/capabilities, and its exact price.
- Upgrade suggestions may explain real benefits, but must not use deceptive urgency, fabricated scarcity, hidden charges, or pressure. The user must choose the upgrade and confirm its displayed price.
- Never auto-upgrade, auto-renew, or silently debit a saved payment method. Ordinary chat stays free even when premium funds are exhausted.

## Premium task consent and payment

Before any premium task begins:

1. Classify the requested work and explain why it is premium. Do not classify a normal chat request as premium merely because a provider is unavailable.
2. Calculate a price/credit quote using a server-side, versioned price catalogue and the 5× cost rule above. Show currency, total price, cost basis, 80/20 allocation, what is included, and relevant limits.
3. Require a separate, explicit user confirmation of that exact quote. A prior purchase, saved payment method, API key, or general acceptance of terms is not consent for a new charge.
4. Revalidate the quote and user balance/payment status on the server before reserving funds.
5. Use idempotent payment and task-creation operations. Never start billable work while payment is pending or unverified.
6. Record a durable audit trail for cost estimate, quote, consent, payment verification, allocation, task start, measured usage, completion, cancellation, and refund/credit adjustment.
7. If the price changes, the quote expires, or the task scope materially expands, stop and ask for fresh confirmation.
8. Never auto-upgrade, auto-renew, silently debit a wallet, or silently use paid AI APIs.
9. If a task fails before meaningful work is delivered, apply the published refund/credit policy. Do not promise automatic refunds until the payment integration supports and verifies them.

## Development and production safety gates

- Keep `IRHCF_ZERO_COST_MODE=true` during building and development.
- Keep paid AI provider execution disabled unless the owner separately approves it, and only after persistent usage metering, atomic budget reservation, reconciliation, and hard-stop tests have been production-verified.
- End-user payment for a premium task is not permission to charge the platform owner's provider account. Premium execution must have a separately approved, cost-bounded execution path; if that path is not available, do not accept payment or start the task.
- Do not add paid infrastructure, paid provider calls, or billing configuration while implementing this policy.
- Do not treat a payment provider's transaction fee as an AI provider's share, or assume that a percentage split is supported by a payment processor.

## Flutterwave Test Mode implementation status

The repository now includes a guarded Flutterwave Test Mode adapter, an authenticated checkout route, webhook signature checking, server-side transaction verification, and persistent quote/transaction records. The adapter rejects keys that do not begin with `FLWSECK_TEST-`. Checkout requires an unexpired server-stored quote and a separate confirmation of the exact quoted amount.

This is a development/test integration only. It is not approval to collect live funds or enable premium execution. The premium task-cost metering path must call the internal `createPremiumQuote()` helper with a trusted measured/bounded cost before a checkout can be created. The frontend must display the quote and ask the user to confirm the exact amount. The Flutterwave Test Mode subaccount must belong to the same test merchant and be configured for a 20% percentage split. Test-mode settlement behavior must be verified before any production review.

No live credentials, dashboard settings, Render secrets, deployments, or real payments are changed by this code.

## Implementation status and release gates

The repository currently contains a provider-neutral financial transaction service and a payment-provider contract, but the credits checkout/webhook tests expect checkout and settlement to remain disabled by default. This policy update does not enable payment collection, split settlement, or premium execution.

Before enabling this commercial flow, implement and test:
- server-side cost metering and a versioned 5× quote calculator;
- daily/weekly/monthly/yearly projections based on actual usage and configurable forecast assumptions;
- a durable service-fund/developer allocation ledger with exact minor-unit reconciliation;
- verified payment collection and webhook settlement, idempotency, refunds/adjustments, and payout reconciliation;
- explicit user quote acceptance and balance reservations;
- verified premium task cost caps and hard stops;
- upgrade messaging and user-facing spend dashboard;
- an approved payment-provider settlement path for actual payouts.

No real payment, provider charge, payout, paid infrastructure, or billing setting may be activated as part of documentation or development work without the owner's separate explicit approval.

## Acceptance criteria before release

- Tests prove normal chat and everyday tasks are never paywalled.
- Tests prove a paid provider cannot be selected for free chat, including during provider failover.
- Tests prove a premium task cannot start without an unexpired server-generated quote and explicit confirmation for that quote.
- Tests prove a changed/expired quote requires renewed confirmation.
- Tests prove no payment is collected and no task starts when payment is pending, failed, or unverifiable.
- Tests prove the free-chat path does not create a billable provider request.
- Tests prove the 5× calculation, 80/20 allocation, rounding, fee treatment, forecasts, and ledger reconciliation.
- Production status distinguishes free provider configured, quota verified, currently available, rate-limited, and unavailable.
- The owner build environment remains at 0 RWF unless the owner explicitly approves a specific charge.
- Actual split payouts remain disabled until recipient identity, account verification, and payment-provider settlement support are confirmed.


## Nkwasibwe Pay sandbox foundation

Nkwasibwe Pay is being developed as a provider-neutral payment core. The initial implementation is only an isolated sandbox simulator, not a licensed payment processor or wallet. It does not contact banks, mobile-money networks, payment gateways, or move real funds. It is opt-in, disabled by default, and forcibly disabled when `NODE_ENV=production`. Simulations are stored in a separate table and never enter the real financial transaction ledger.

Sandbox allocation uses exact integer arithmetic: developer share = floor(total minor units × 80 / 100), and service-fund share = the remainder. This makes the simulated allocations reconcile exactly, including rounding. It is not a payout instruction.

Real collection, custody, transfer, or payout must remain disabled until the legal operating model and applicable BNR authorization/licensing are confirmed, licensed financial partners are contracted, KYC/AML and consumer protections are implemented, and independent security and reconciliation reviews are complete. No real-money feature, paid infrastructure, paid API, or production activation is authorized by the sandbox implementation.
