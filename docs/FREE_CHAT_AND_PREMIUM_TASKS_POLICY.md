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

## Premium task consent and payment

Before any premium task begins:

1. Classify the requested work and explain why it is premium. Do not classify a normal chat request as premium merely because a provider is unavailable.
2. Calculate a price/credit quote using a server-side, versioned price catalogue. Show currency, total price, what is included, and any relevant limits before execution.
3. Require a separate, explicit user confirmation of that exact quote. A prior purchase, saved payment method, API key, or general acceptance of terms is not consent for a new charge.
4. Revalidate the quote and user balance/payment status on the server before reserving funds.
5. Use idempotent payment and task-creation operations. Never start billable work while payment is pending or unverified.
6. Record a durable audit trail for quote, consent, payment verification, task start, usage, completion, cancellation, and refund/credit adjustment.
7. If the price changes, the quote expires, or the task scope materially expands, stop and ask for fresh confirmation.
8. Never auto-upgrade, auto-renew, silently debit a wallet, or silently use paid AI APIs.
9. If a task fails before meaningful work is delivered, apply the published refund/credit policy. Do not promise automatic refunds until the payment integration supports and verifies them.

## Development and production safety gates

- Keep `IRHCF_ZERO_COST_MODE=true` during building and development.
- Keep paid AI provider execution disabled unless the owner separately approves it, and only after persistent usage metering, atomic budget reservation, reconciliation, and hard-stop tests have been production-verified.
- End-user payment for a premium task is not permission to charge the platform owner's provider account. Premium execution must have a separately approved, cost-bounded execution path; if that path is not available, do not accept payment or start the task.
- Do not add paid infrastructure, paid provider calls, or billing configuration while implementing this policy.
- Do not treat a payment provider's transaction fee as an AI provider's share, or assume that a percentage split is supported by a payment processor.

## Revenue split status

A proposed 20/80 split is **not implementation-ready** until the owner specifies who receives the 20% and who receives the 80%, and confirms the intended meaning (for example, platform fee versus seller/creator payout). Do not invent recipients, payout accounts, split rules, or payment-provider capabilities. Until clarified, no new revenue split or automated payout behavior may be enabled.

## Acceptance criteria before release

- Tests prove normal chat and everyday tasks are never paywalled.
- Tests prove a paid provider cannot be selected for free chat, including during provider failover.
- Tests prove a premium task cannot start without an unexpired server-generated quote and explicit confirmation for that quote.
- Tests prove a changed/expired quote requires renewed confirmation.
- Tests prove no payment is collected and no task starts when payment is pending, failed, or unverifiable.
- Tests prove the free-chat path does not create a billable provider request.
- Production status distinguishes free provider configured, quota verified, currently available, rate-limited, and unavailable.
- The owner build environment remains at 0 RWF unless the owner explicitly approves a specific charge.
- The 20/80 split remains disabled until its recipients and legal/payment settlement path are confirmed.
