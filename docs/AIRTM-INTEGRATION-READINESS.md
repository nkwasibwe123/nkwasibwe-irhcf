# Airtm integration readiness and privacy

This document defines the safe onboarding boundary for any future Airtm integration in Nkwasibwe IRHCF. It contains no customer identity data, personal email addresses, government-ID numbers, API credentials, or payment destination details.

## Do not collect identity data in chat or ordinary application fields

- Never request a user's government-ID number, document photos, password, one-time code, API secret, or API key in ChatGPT, GitHub issues, source code, logs, analytics, or ordinary IRHCF profile fields.
- A user who must complete Airtm KYC must submit the requested information only through Airtm's official authenticated verification flow.
- IRHCF must not claim that an account is KYC-verified based on an email address, a typed ID number, a screenshot, or a user assertion.
- Store only the minimum integration state required by the product (for example, provider account linked / unlinked and provider-issued non-secret account identifiers). Never store raw government-ID documents unless a separately approved compliance design and secure document vault are implemented.

## Airtm account prerequisites

Before attempting an integration, the account owner must independently confirm with Airtm that:
1. The Airtm account is verified and login two-factor authentication (2FA) is enabled.
2. The intended product is available for the account and business use case.
3. Production or sandbox API credentials can be issued for the selected integration.
4. The applicable product, countries, currencies, fees, settlement rules, and webhook/signature requirements are understood.

Airtm's help documentation says API credentials are generated in the account's Settings > Applications area and require a verified account and login 2FA. Its help page also says credentials cannot currently be generated from the Airtm mobile app. Do not ask users to paste credentials into chat; provision them only through a restricted secret manager or deployment secret interface.

Official references:
- https://help.airtm.com/en/support/solutions/articles/47001229393-about-api-credentials
- https://help.airtm.com/en/support/solutions/articles/47001229360-about-api-documentation-and-scope-of-integration
- https://help.airtm.com/en/support/solutions/articles/47000229686-why-do-i-need-to-verify-my-account-

## Choose the correct Airtm product

Do not treat these products as interchangeable:

- **Airtm Connect:** a user-consented wallet-linking experience. The user authorizes the connection through Airtm's hosted flow and can revoke it. This is the relevant path to investigate if a user wants to link their own Airtm wallet to IRHCF.
- **Airtm Purchase API / pay-ins:** merchant collection flows between Airtm accounts, subject to the merchant account's approved scope. Confirm supported flows, currencies, and fees with Airtm before implementation.
- **Airtm Embedded Payments:** a partner/enterprise payout integration with sender/receiver, quote, execution, funding, and compliance requirements. It is not a generic personal-wallet email transfer.

Official product references:
- https://www.airtm.com/en/business/connect/
- https://api.enterprise.airtm.com/embedded/docs
- https://www.airtm.com/en/business/embedded-payments/

## Required engineering controls before activation

No Airtm integration may be activated until all of the following are implemented and verified:

1. Airtm has approved the specific IRHCF business/product and use case.
2. Credentials are stored as restricted server-side secrets; never in the browser bundle, Git, logs, or database plaintext.
3. OAuth/consent and callback state use cryptographically random, single-use, expiring state bound to the authenticated IRHCF account.
4. Every transaction has a server-generated idempotency key and a unique provider transaction reference.
5. Webhook signatures are verified against the official Airtm specification; replayed, unsigned, stale, or mismatched notifications are rejected.
6. Provider status is queried server-to-server before any wallet credit or payout is finalized. Browser redirects and screenshots are never payment proof.
7. Amount, currency, recipient, account ownership, and transaction status are matched exactly.
8. Failed, expired, reversed, and disputed transactions have explicit handling and audit trails.
9. A sandbox end-to-end test suite passes before production credentials are provisioned.
10. The customer sees the exact amount, currency, fee, and action and explicitly authorizes each transfer where required.

## Current activation status

- Airtm account verification: not confirmed by IRHCF.
- Airtm business/API approval: not confirmed.
- Airtm API credentials: not configured.
- Airtm Connect: not integrated.
- Airtm payment collection or payout: not active.
- Wallet credits from Airtm: disabled.

A user-provided email address or government-ID number does not change any of these states. Do not embed such personal details in this repository. No Airtm transaction, wallet credit, or payout may be claimed as completed until provider-side evidence and the IRHCF ledger agree.
