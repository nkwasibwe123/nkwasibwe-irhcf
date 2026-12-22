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
- No upload is public without explicit user approval and a completed rights/quality review. The upload UI also requires the channel owner to declare whether realistic altered/synthetic media is present and whether the video is made for kids.
- AI-generated or altered content disclosures must be applied when required by the platform.
- No guaranteed income, monetization approval, viral reach or superiority over every human creator.
- Stop publishing when rights, factual accuracy, platform policy, account security or user consent is uncertain.
- Respect YouTube API quota, OAuth requirements, API Services Terms and required user-facing controls.

## Current implementation boundary

The backend contains a consent-gated upload route for a user's own completed video-generation job. The route checks venture/video ownership, requires an active connected YouTube account with the upload OAuth scope, requires per-video user/rights/quality confirmations, downloads the completed video through the configured provider, enforces a 512 MB transfer cap, prevents duplicate source-video submissions and records the returned YouTube video ID. The Hand of God dashboard now includes venture creation, a production-brief form that queues a persistent task with `workspace=handOfGod`, completed-video selection, YouTube authorization and per-upload approval controls. The task brief instructs the task engine to research, script, produce, edit and verify an original video, while explicitly forbidding publication. The end-to-end agent handoffs and final media artifact still require real deployment/provider verification. The real YouTube OAuth and upload flow has **not** yet been exercised against a live channel; the current route tests use injected provider mocks. YouTube Analytics, settled-earnings reconciliation and payouts remain incomplete.

## Revenue calculation

All money calculations use integer minor units to avoid floating-point currency errors. The distributable amount is:

`gross - refunds - platform fees - production costs - taxes`

The calculation requires a settlement evidence object containing a settled status, provider name, provider transaction reference and verification timestamp. The calculation helper validates that evidence shape, but it does not independently call the payment provider; only a trusted server-side reconciliation service may construct this object after verifying the provider's signed webhook or API response. The developer receives 90%; the user receives the remainder representing 10%, with integer arithmetic so the two shares sum exactly to the distributable amount. This helper is not a payout authorization.


## Implemented upload API

- The production brief form queues an authenticated persistent task with creator-venture metadata; public publishing is explicitly not authorized by that task.
- `GET /api/hand-of-god/youtube/videos` lists completed video-generation jobs owned by the signed-in user, excluding source videos already uploaded or in progress.
- `POST /api/hand-of-god/youtube/ventures/:ventureId/upload` uploads a selected completed video after explicit per-video approval, rights confirmation, quality confirmation, a connected YouTube OAuth account and the `youtube.upload` scope.
- Upload attempts are recorded in `hand_of_god_venture_uploads`; a duplicate source video is rejected rather than silently uploaded twice.
- The route is tested with mocked provider and OAuth dependencies. A real channel upload, Google app verification and production deployment are still pending.
