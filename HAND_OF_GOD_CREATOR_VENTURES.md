# Hand of God — Creator Ventures & Revenue Projects

Hand of God can help a user discover, validate, build and operate income-generating projects. The first creator-business workflow is YouTube content production. It is a staged, evidence-driven system, not a promise of income or guaranteed audience growth.

## Product hierarchy

- Hand of God: understands the user's chosen goals, proposes opportunities, presents decisions and reports progress.
- Main Auto N Control: executes approved technical plans, delegates to specialist agents, monitors jobs and enforces platform/security controls.
- Specialist agents: research, strategy, writing, fact-checking, rights review, media production, quality assurance, publishing and growth analysis.
- Finance subsystem: reconciles provider-confirmed receipts and calculates auditable allocations.

## YouTube creator venture lifecycle

1. Opportunity research: analyze public trends, audience questions, search demand, competitor gaps and evidence sources. Trend signals are hypotheses, not proof of future views.
2. Venture strategy: choose niche, target audience, language, region, positioning, unique value and a realistic publishing cadence.
3. Channel setup: the user creates or selects the Google/YouTube account and channel. IRHCF must not ask for or store a Google password. YouTube channel creation is not treated as an API capability; the user completes account/channel setup in Google's interface.
4. OAuth connection: the user explicitly authorizes YouTube access. Request the narrowest scope needed, initially `youtube.upload`; analytics scopes are separate and require separate consent as needed. Store refresh credentials encrypted, restrict access, support revocation and never expose tokens to agents or logs.
5. Production: create original scripts, narration, visuals, edits, subtitles and thumbnails. Track source provenance and licenses for music, images, clips, fonts and voice assets.
6. Quality gates: verify factual claims, originality, rights, audio/video integrity, accessibility, metadata, disclosures and platform policies. Reject repetitive, mass-produced or misleading output.
7. Publishing: show title, description, audience declarations, privacy setting and preview. Require explicit approval before the first public upload. Support private/unlisted test uploads and user-selected privacy for each upload. Persist the returned video ID and verify upload status.
8. Growth: inspect authorized analytics and public performance signals; optimize based on retention, watch time, satisfaction signals and actual audience feedback, not clickbait or fake engagement.
9. Revenue: reconcile settled platform payments only. Never infer earnings from views, estimates or screenshots alone. Track refunds, platform fees, production costs and taxes before calculating shares.
10. Payout: the 90% developer / 10% user allocation is the requested business rule for this venture. A calculation is not a payout. Payout requires explicit approval, verified recipient destinations, provider confirmation, idempotency, audit logs and legal/tax review.

## Initial multi-agent team

| Agent | Responsibility | Required output |
|---|---|---|
| Research | Trend and audience research | Dated evidence, source URLs, uncertainty |
| Strategy | Channel and business strategy | Differentiation, audience, cadence, risk |
| Script | Original storytelling | Script, hook, references, CTA |
| Fact-check | Claim verification | Claim-level sources and corrections |
| Rights | Asset provenance | Licenses, permissions, attribution |
| Media producer | Audio/video editing | Rendered master and project assets |
| Quality | Technical and policy checks | Pass/fail report and blockers |
| Publishing | OAuth-authorized upload | User-approved metadata and video ID |
| Growth | Performance analysis | Analytics and next experiments |
| Finance | Revenue reconciliation | Settled receipts, deductions, split ledger |

## Required safeguards

- User owns the connected channel and controls consent, upload privacy and revocation.
- Never create or use accounts through fake identities, credential sharing, automation that violates platform rules, or bypassing verification.
- Never buy views, subscribers, likes, comments or engagement.
- Never copy competitors' videos, scripts, thumbnails or voices. Use trends as inspiration for original work only.
- No upload is public without explicit user approval and a completed rights/quality review.
- AI-generated or altered content disclosures must be applied when required by the platform.
- No guaranteed income, monetization approval, viral reach or superiority over every human creator.
- Stop publishing when rights, factual accuracy, platform policy, account security or user consent is uncertain.
- Respect YouTube API quota, OAuth requirements, API Services Terms and required user-facing controls.

## Current implementation boundary

The backend already contains a YouTube upload adapter and Google OAuth utilities. This new module adds a creator venture plan, multi-agent production stages, a strict publish gate and a verified-settlement-only 90/10 calculator. It does **not** yet connect a channel, obtain OAuth consent, generate/render media, publish a video, read YouTube Analytics, receive YouTube earnings, or make payouts. Those require secure token persistence, provider wiring, UI approval flows, job orchestration, webhook/reconciliation work and end-to-end tests.

## Revenue calculation

All money calculations use integer minor units to avoid floating-point currency errors. The distributable amount is:

`gross - refunds - platform fees - production costs - taxes`

The calculation requires a settlement evidence object containing a settled status, provider name, provider transaction reference and verification timestamp. The calculation helper validates that evidence shape, but it does not independently call the payment provider; only a trusted server-side reconciliation service may construct this object after verifying the provider's signed webhook or API response. The developer receives 90%; the user receives the remainder representing 10%, with integer arithmetic so the two shares sum exactly to the distributable amount. This helper is not a payout authorization.
