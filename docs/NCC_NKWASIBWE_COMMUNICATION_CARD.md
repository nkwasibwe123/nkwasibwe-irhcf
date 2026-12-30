# NCC — Nkwasibwe Communication Card

## Product identity
- Full name: **NCC — Nkwasibwe Communication Card**.
- Brand owner/product: Nkwasibwe IRHCF.
- The card design uses a deep navy/blue base, gold accents, a chip/contactless motif, NCC branding, Nkwasibwe IRHCF identity, cardholder name, validity field, member number, and a clear free-member-card label.
- The card should bring communication and payment-service access together in one account experience.

## Two identifiers — never confuse them
### NCC member number
- The requested Rwanda-format member identifier is exactly 10 decimal digits: `250` followed by 7 digits.
- `250` is the Rwanda country calling code used as the requested visual prefix; this is an internal NCC member identifier, not an E.164 phone number and not a payment-card PAN.
- Allocate only on the server after authenticated account verification.
- Generate the seven-digit suffix with a cryptographically secure random generator; enforce a database UNIQUE constraint and retry collisions.
- Never derive the suffix from a user's phone, email, database ID, date of birth, or other personal data.
- Never issue an identifier from the browser or localStorage. Never expose an unissued sample as a real assigned number.
- Use a masked number in ordinary screens and logs. Full display is allowed only in the authenticated cardholder view if the product's privacy review approves it.

### Payment-card number
- A Visa/Mastercard or other network PAN is issued only by an authorized issuing bank/processor under its scheme and PCI obligations.
- Do not fabricate a PAN, CVV, expiry, chip credentials, token, or payment capability.
- Do not store raw PAN/CVV in Nkwasibwe. Use issuer-hosted/tokenized flows and provider references.
- The current UI is a design preview only. It does not issue a card or authorize a payment.

## Free-card policy
- Nkwasibwe's target is no charge to the user for requesting and receiving the basic NCC membership card.
- The card must not silently incur issuance, replacement, delivery, annual, top-up, ATM, transaction, FX, or network fees.
- Any unavoidable third-party fee must be disclosed before the user consents. If the product promise is a free card, Nkwasibwe must fund an agreed issuer cost from an explicitly approved budget or not launch that card route.
- Development and sandbox work must remain zero-cost. No paid issuer/API, paid infrastructure, or live transaction is enabled without explicit owner approval.
- Do not imply that all MTN, Airtel, eKash, Visa, Mastercard, cash, bill, or remittance services are free. Availability and tariffs are provider- and route-specific.

## Planned card-face information
- NCC
- Nkwasibwe Communication Card
- Nkwasibwe IRHCF identity/logo
- 10-digit NCC member number (only after issuance)
- Cardholder name (verified profile value)
- Valid-through date (only if the issuer/card product defines one)
- "FREE MEMBER CARD" (only while the no-fee promise is contractually funded)
- Short brand line: "CONNECT · COMMUNICATE · PAY · EMPOWER"
- Network marks only after written brand-use approval and actual integration/acceptance.

Do not print PIN, CVV, OTP, account password, full phone number, or other authentication secrets on the card.

## Planned services
- Communication: airtime, voice, SMS and data bundles.
- Transfers: NCC-to-NCC, MTN, Airtel, bank and interoperable wallet routes where partner APIs/agreements and regulatory approvals permit.
- Payments: merchant, online, QR, bills, utilities and approved public-service collections.
- Cash services: authorized cash-in, cash-out and agents.
- Card transactions: issuer-supported online and contactless use.
- Account controls: card status/freeze, limits, transaction history, receipts, disputes and support.

Each route must have a server-controlled availability state: `available`, `temporarily_unavailable`, `coming_soon`, `not_eligible`, or `disabled_compliance`. A catalogue listing is not proof of an active integration.

## Security and compliance launch gates
1. Confirm the BNR regulatory structure and written partner/issuer permissions before any live e-money, transfer, acquiring, remittance, or card activity.
2. Complete KYC/KYB, AML/CFT, sanctions, fraud monitoring, risk limits, complaints, dispute, reversal, and safeguarding responsibilities with licensed partners.
3. Keep card/PAN data in the issuer's PCI-scoped environment; use tokenized references.
4. Use authenticated server-side issuance, authorization, signed webhooks, idempotency, audit events, reconciliation, and account/card lifecycle controls.
5. Verify cardholder identity before issue, reissue, freeze, unfreeze, or sensitive changes; apply step-up authentication.
6. Do not represent sandbox or preview states as live funds, active card issuance, or successful transactions.

## Current implementation status
- Added an NCC design preview and planned service list to the Nkwasibwe Pay dashboard.
- The preview uses a masked placeholder `250 •••• •••`, not a real member number.
- No member-number allocation, card issuance, PAN, card processor, MTN/Airtel integration, cash-in/out, or live payment capability is implemented by this preview.
- No external paid service or real-money operation is enabled.
- Next implementation stage requires account-schema inspection and a privacy-safe server-side member-number issuance design, followed by approved issuer/provider integrations.


## Privacy-safe member-number issuance (implemented in this branch)
- Authenticated endpoint: `POST /api/payments/nkwasibwe-pay/ncc/card/issue` with `confirmFreeMemberCard: true`.
- Read endpoint: `GET /api/payments/nkwasibwe-pay/ncc/card`, scoped to the authenticated account.
- The server creates one membership card per user. A PostgreSQL unique constraint protects both `user_id` and `member_number`.
- Number format is exactly `250` plus seven cryptographically random decimal digits (10 digits total). The suffix is not derived from year of birth, sex, name, phone, email, or database ID.
- The card shows the verified account name and `MEMBER SINCE` year separately. Sex and date of birth are not printed or encoded in the public member number.
- Issuance is idempotent: repeat requests return the existing card rather than creating another. Random-number collisions are retried.
- The member number is an internal NCC identifier, not a phone number, PAN, or bank-issued card. No funds, payment credentials, or third-party network services are activated.
- The dashboard request button requires authentication and explicit click; the backend requires a confirmation flag and rate limits when the shared limiter is configured.
- The new route and tests are mounted in the backend server, with the schema initialized at startup.
