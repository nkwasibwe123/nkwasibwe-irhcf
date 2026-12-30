# NCC — Rwanda Communications, Mobile Money and Irembo Service Directory

## Purpose and truthful availability
NCC (Nkwasibwe Communication Card) is the free identity and communication entry point. Its service directory is intended to bring together common services people use through MTN Rwanda, Airtel Money Rwanda and IremboGov.

This document defines the complete product catalogue and safe integration plan. It does **not** claim NCC is already an MTN/Airtel agent, mobile-money operator, bank, government portal, Irembo agent, card issuer, or licensed payment provider. Listing a service is not permission to execute it.

Development must remain strictly zero-cost. Do not call paid APIs, create billable infrastructure, collect real funds, or activate production transactions without the owner's separate explicit approval. Any provider integration requires written authorization and applicable regulatory approval.

## NCC home service groups

### 1. NCC account and communication
- Free NCC membership card and public NCC identifier.
- Profile, privacy/discoverability controls, contacts, NCC member search.
- Direct and group messaging, permitted file/media sharing, voice notes.
- Internet-based voice/video calls; no NCC airtime charge, but both devices need internet.
- Notifications, blocked users, report abuse, support and account security.

### 2. MTN Rwanda / MoMo-compatible service directory
- Send and receive money; request money; recipient verification.
- Wallet balance, mini/full statements, transaction history and receipts (only from an authorized provider account).
- Cash-in/deposit and cash-out/withdrawal through authorized agents, bank or approved channels.
- Buy MTN airtime for self or another person; voice, SMS and data bundles.
- Pay electricity/REG, water/WASAC, TV subscriptions, internet/postpaid and other supported billers.
- Pay RRA/tax and approved government collections.
- Merchant/till and QR payments, online checkout, payment links and invoices.
- Business collections, bulk disbursements, payroll and supplier payments.
- Inbound/outbound international remittance in approved corridors.
- Savings and short-term credit only as products of an authorized financial partner.
- Loyalty/rewards, promotions and customer support where operator terms permit.

### 3. Airtel Rwanda / Airtel Money-compatible service directory
- Airtel-to-Airtel and supported cross-network transfers.
- Cash-in and cash-out through authorized channels.
- Buy airtime for self or another person; buy voice/data bundles.
- Pay electricity, water, TV, solar, transport/Tap & Go, Airtel postpaid, insurance and school fees where currently supported.
- Government collections such as RRA, Irembo service bills, BNR e-sub and Ejo Heza/RSSB where supported and approved.
- Merchant and third-party payments, aggregation/payment-gateway routes where contracted.
- Business collections and approved bulk payments.
- Inbound/outbound international remittance where supported.
- Virtual-card access only through the relevant authorized issuer/provider; never create or imitate Airtel card credentials.
- Event ticketing and supported rewards/promotions.

### 4. IremboGov — public and government services
NCC should provide a searchable directory and a safe hand-off to the official IremboGov service/application flow. Government applications, approvals, certificates and official fees remain controlled by the responsible public institution and IremboGov.

Directory categories, based on IremboGov's current public help centre:
- Family and civil registration: birth, marriage/family and related certificates.
- Immigration and emigration: visas, permits, passports and related services.
- Identification: National ID application, correction and replacement.
- Land: land title services, title transfer/update and related payments.
- Car and motor services: driving licences, vehicle inspection, traffic fines and transport authorizations.
- Health: eligible health-related services, yellow fever/COVID-related services where offered, and community-based health insurance (Mutuelle).
- Police and criminal records: traffic police services, criminal investigation/clearance and other listed certificates.
- Notarization and Gazette services.
- Education: TVET, REB, HEC and diploma equivalency services.
- Local government and residence-related certificates.
- NGOs and faith-based organization services.
- Museums and cultural bookings.
- Media accreditation.
- Diaspora services and consular-related workflows where listed.
- Other public institution services as they are published by IremboGov.

IremboGov advertises 250+ public services. NCC must not invent an exhaustive list of individual service forms or imply every service is integrated. The directory should link users to the official catalogue for the current list and requirements.

### 5. Other everyday services
- Bank-to-wallet and wallet-to-bank transfers when supported by a contracted licensed partner.
- Merchant QR, online purchases and invoices.
- Insurance, school/university, transport, utility and subscription payments when biller integration is authorized.
- Vouchers, event tickets, approved digital products and loyalty.
- Financial education, receipts, statements, dispute tracking and customer care.

## Irembo workflow in NCC
1. User chooses an Irembo category/service from the directory.
2. NCC explains that the official application is completed on IremboGov and opens the official service page.
3. User submits information directly to IremboGov; NCC must not collect National ID, passport, land, health or other government application data unless a formal approved integration and privacy basis exist.
4. IremboGov generates the official application/Bill ID and determines the official service fee.
5. If the user returns to NCC, they may enter a Bill ID to open official payment instructions or the official Irembo application status page. NCC must never claim an application or payment succeeded without an authoritative partner response.
6. Where IremboGov offers MTN MoMo or Airtel Money payment, the user completes the payment through the official provider prompt/USSD/portal. Do not scrape Irembo pages or automate payment submission.
7. NCC may save a user-entered reference locally only with explicit consent and appropriate security; do not store government documents or payment PINs.

## Service status and UI rules
Every service item must be controlled by the backend and show one of:
- `available`: exact service and user route are approved, connected and operational.
- `official_portal`: directory/help is available and the user must continue on the official provider portal.
- `coming_soon`: roadmap item only; no execution control.
- `temporarily_unavailable`: provider or official service is unavailable.
- `not_eligible`: user, account, product or jurisdiction does not qualify.
- `disabled_compliance`: disabled pending written partner, legal, licensing, security or risk approval.

Do not show a service as available just because it appears in this catalogue. The frontend cannot override backend status. For all paid third-party services, show the official/provider fee, any NCC fee (target zero unless separately approved), amount, recipient, validity and terms before the user confirms. Never silently add a fee or deduct funds.

## Transaction and application safety
- Never ask for or store an MTN/Airtel/Irembo PIN, OTP, card CVV or password.
- Use official provider-hosted authorization/push flows only after contracts and API access are approved.
- Authenticate the user; apply KYC/AML, sanctions, fraud and transaction limits where required.
- Fetch provider-side recipient, biller, fees, eligibility and amount; never trust client-supplied success.
- Require a clear confirmation for every payment or transfer.
- Use idempotency keys, signed webhooks, provider verification, double-entry accounting, reconciliation, receipts and dispute/reversal processes.
- Do not custody customer funds or represent NCC membership numbers as bank accounts, phone numbers or payment card numbers.
- Keep NCC free membership and communication separate from mobile-money wallets and from premium AI-task billing.

## Phased implementation
### Phase 0 — zero-cost directory and sandbox
- Display service categories, descriptions, provider labels, official links, and truthful availability states.
- No provider API calls, real balances, real transactions, payment collection or application automation.
- Use local fixture data for UI tests only, visibly labelled as demo.

### Phase 1 — official portal hand-offs
- Link to official MTN, Airtel and Irembo pages/help centres.
- Provide safe instructions and user-controlled return-to-NCC reference tracking.
- Verify links and provider terms; do not scrape or impersonate provider sites.

### Phase 2 — authorized non-financial integrations
- Only integrations with written permission, scoped data access, privacy review and security testing.

### Phase 3 — financial provider integrations
- Written agreements with licensed providers, exact API product permissions, BNR/legal confirmation, KYC/AML responsibilities, safeguarding and settlement model, pricing and dispute SLAs.
- Implement one product and provider route at a time; do not infer cross-network interoperability.

### Phase 4 — advanced regulated services
- Remittance, savings, credit, card issuing, bulk payouts and custody only through specifically authorized institutions and approved corridors/products.

## Official reference sources
- MTN Rwanda MoMo: https://www.mtn.co.rw/momo/
- MTN Rwanda MoMo App and biller examples: https://www.mtn.co.rw/momo-app/
- Airtel Money Rwanda customer service guide (service catalogue): https://cdn-webportal.airtelstream.net/website/rwanda/assets/pdf/Airtel_Money_Customer_Service_Chatter.pdf
- Airtel Money Rwanda contact/site: https://airtelmoney.rw/contact-us
- IremboGov official portal: https://irembo.gov.rw/
- IremboGov official help centre and service categories: https://support.irembo.gov.rw/en/support/home
- IremboGov official payment instructions (MTN/Airtel options): https://support.irembo.gov.rw/en/support/solutions/articles/47001146862-how-to-pay-for-a-service
- IremboGov application/payment status instructions: https://support.irembo.gov.rw/en/support/solutions/articles/47001147987-how-to-track-an-application-or-payment-status

## Current status
This is a product catalogue and integration plan. NCC's current PR does not yet implement these mobile-money or Irembo transactions. MTN MoMo, Airtel Money and Irembo payments remain official-portal hand-offs/roadmap items until written authorization, integration access, regulatory review and explicit owner approval are in place. No live money movement, paid service, paid API or production deployment is enabled by this document.
