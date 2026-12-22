# Hand of God — personal support layer

Hand of God is the top-level, user-facing personal support dashboard in Nkwasibwe IRHCF. It sits above Main Auto N Control in the product hierarchy.

## Responsibilities
- Help the user express goals, routines, preferences and support needs.
- Provide a goals/preferences form so the user can define desired lifestyle, routines, communication preferences and support notes; use these for chat personalization only when the user explicitly enables consent.
- Provide a dashboard check-in form where the user explicitly selects a mood, shares an optional note, chooses support areas and can flag an immediate safety concern.
- Help discover and build creator ventures, queue production briefs through the persistent task engine and publish user-approved videos through a connected YouTube channel.
- Offer user-directed wellbeing check-ins; never claim to know a user's feelings without their own input.
- Help plan daily life, work, study, relationships and personal projects.
- Help the user understand options, prepare messages, organize evidence and seek lawful, safe assistance.
- Coordinate user-approved actions through IRHCF services and report what was actually completed.
- Surface safety guidance when the user explicitly flags immediate danger.

## Relationship to Main Auto N Control
Hand of God owns the personal-support experience and decides what user-approved assistance is needed. Main Auto N Control remains the technical orchestration layer for agents, tools, software construction, cloud services and system operations. Hand of God can request work from that layer through authenticated, policy-checked interfaces; it does not bypass those controls.

## Privacy and safety rules
- Personal profiles and check-ins are scoped to the authenticated user.
- The user chooses what personal information to save and can update their preferences and consent.
- No covert monitoring, emotion inference from passive signals, or hidden profiling.
- No contacting other people, changing devices/accounts, spending money, or making legal/financial commitments without explicit approval.
- No claim of emergency dispatch or physical protection. For immediate danger, direct the user to local emergency services or a trusted person.
- “Fight for the user” means lawful advocacy, safety planning, documentation, clear communication and helping the user access appropriate support—not violence, retaliation, impersonation or unauthorized access.

## API foundation
Authenticated endpoints under `/api/hand-of-god`:
- `GET /overview`
- `PUT /profile`
- `POST /check-ins`
- `GET /check-ins`
- `POST /support/plan`

The current branch includes the Hand of God dashboard, user-controlled goals/preferences with an explicit personalization consent flag, user-directed wellbeing check-in UI, creator venture planning, persistent production-task briefs and a consent-gated YouTube upload route. The full multi-agent production chain, real YouTube OAuth/upload against a live channel, YouTube Analytics, settled-revenue reconciliation, payout workflow, device integrations and emergency-response integrations are not yet complete or production-verified.
