# Nkwasibwe Pay — Full Mobile Money Service Catalogue

## Purpose
Nkwasibwe Pay is intended to become a broad digital payments and financial-services access layer for Nkwasibwe IRHCF users in Rwanda, with a service catalogue comparable in breadth to services customers may encounter in MTN MoMo and Airtel Money.

This catalogue is a product roadmap, not a statement that Nkwasibwe currently offers these services or has authority to provide them. Live services must be delivered by Nkwasibwe only where legally permitted, or through contracted, appropriately licensed providers. Provider availability, pricing, eligibility, limits, and terms must be checked for each route.

## Product principles
- A simple, accessible interface with English and Kinyarwanda support.
- Clear recipient, amount, fees, limits, and final confirmation before every transaction.
- No hidden deductions. The sender and recipient must see the exact amount and who pays any external provider fee.
- Target zero Nkwasibwe fee for eligible person-to-person transfers. A partner fee must not be silently deducted; it must be funded by an approved subsidy or the route must be unavailable.
- Keep P2P funds and ledger separate from premium AI-task revenue, developer allocation, and Service Fund.
- No customer funds held by Nkwasibwe until licensing, safeguarding, and partner structure are approved.
- Development remains strictly zero-cost. Do not activate paid APIs, infrastructure, live credentials, or live transactions without explicit owner approval.

## Service catalogue

### A. Wallet and account access
- Account onboarding and identity verification through approved KYC provider/partner.
- Wallet/account profile and masked account identifier.
- Available balance and available-to-spend balance, only when backed by a regulated provider ledger.
- Mini statement, full statement, receipts, transaction search, downloadable statements.
- Transaction PIN setup/change/reset with secure identity checks.
- Account limits, account status, trusted devices, session management, and notifications.
- Customer support, complaints, fraud reporting, and transaction dispute tracking.

### B. Person-to-person transfers
- Nkwasibwe user to Nkwasibwe user.
- MTN MoMo to Nkwasibwe / Nkwasibwe to MTN MoMo, if partner APIs and interoperability arrangements allow.
- Airtel Money to Nkwasibwe / Nkwasibwe to Airtel Money, if partner APIs and interoperability arrangements allow.
- Cross-network transfers between supported licensed wallets using approved rails such as Rwanda's interoperable payment infrastructure.
- Bank-to-wallet and wallet-to-bank transfers where supported.
- Recipient verification, masked phone/account number, confirmation screen, transaction PIN, idempotency, status tracking, and receipt.
- Scheduled transfers and saved beneficiaries only after risk controls and provider approval.
- Request money / payment request, with explicit recipient approval.

### C. Cash services
- Cash-in/deposit through authorized agents or partner channels.
- Cash-out/withdrawal through authorized agents or partner channels.
- Bank account cash-in and cash-out.
- ATM access where a partner supports it.
- Agent locator, agent details, service availability, and provider fee disclosure.
- Cash services must never be simulated as completed cash settlement in production.

### D. Airtime and connectivity
- Buy airtime for self.
- Buy airtime for another person.
- Buy voice, SMS, and data bundles.
- Select eligible network and bundle.
- View bundle details, validity, price, and confirmation.
- Bundle/airtime transaction history.
- Network-specific services only through authorized operator integrations.

### E. Bills, utilities, and public services
- Electricity / prepaid power tokens.
- Water bills.
- TV subscriptions.
- Internet and telecom postpaid bills.
- School and university fees.
- Insurance premiums.
- Solar and pay-as-you-go energy payments.
- Transport and Tap & Go services where supported.
- Government payments, tax payments, and approved public-service payments.
- Irembo services and other government collections where formal integration is available.
- RSSB / Ejo Heza contributions where approved.
- RRA and other statutory payments where approved.
- Every biller must have verified account lookup, amount validation, provider confirmation, receipt, and reversal/dispute procedure.

### F. Merchant and commerce payments
- QR merchant payments.
- Merchant till / pay code.
- Online checkout.
- In-app checkout for Nkwasibwe services.
- Merchant-to-merchant transfers.
- Refunds and reversals.
- Merchant onboarding, KYB, settlement statements, and reconciliation.
- Payment links and invoices.
- Ticketing and event payments where an authorized ticketing partner is integrated.

### G. Business and bulk payments
- Business collections.
- Bulk disbursements to approved recipients.
- Salary and supplier payments through licensed partner rails.
- Partner payouts and beneficiary management.
- Approval workflows, maker-checker controls, limits, and downloadable reports.
- API/webhook access for approved business customers.
- Strong segregation of business roles and audit logs.

### H. International remittance
- Receive international remittances (inbound) through licensed remittance partners.
- Send international remittances (outbound) only in approved corridors and through authorized providers.
- Show exchange rate, amount received, provider charges, expected timing, and recipient details before confirmation.
- Apply sanctions screening, AML/CFT controls, source-of-funds checks, limits, and reporting.
- Do not advertise a corridor until provider, country, currency, and compliance coverage are confirmed.

### I. Savings and credit access
- Savings products through a licensed bank or financial institution.
- Goal-based savings or locked savings only where the licensed partner supports them.
- Loan application referral or partner-originated credit.
- Loan balance, repayment, and statement views only through authorized integrations.
- Display interest, fees, term, eligibility, and total repayment before user consent.
- Nkwasibwe must not independently take deposits, promise interest, or issue loans without the required authorization.

### J. Cards and other payment instruments
- Virtual or physical prepaid/debit card access only through an authorized issuing bank/processor.
- Card freeze/unfreeze, limits, transaction history, and dispute support if supported by issuer APIs.
- Tokenized card data only; never store raw card PAN/CVV.
- Event tickets, vouchers, and approved digital value products through contracted partners.

### K. Loyalty and customer experience
- Rewards/loyalty points only where funded and contractually supported.
- Transaction notifications by in-app message, SMS, or email through approved providers.
- Favorites, saved billers, saved recipients, and recurring instructions with explicit consent and cancellation.
- Financial education and spending summaries based on user-authorized transaction data.

## Universal transaction lifecycle
1. Authenticate user and apply risk checks.
2. Resolve recipient, biller, merchant, or provider from trusted data.
3. Fetch authoritative fees, limits, eligibility, and quote from the provider.
4. Show amount, currency, recipient, exact recipient proceeds, all fees, and expected timing.
5. Obtain explicit confirmation and step-up authentication.
6. Submit with an idempotency key.
7. Verify provider response or signed webhook; do not trust client-supplied success.
8. Post balanced ledger entries only after the required settlement state.
9. Notify parties and issue a receipt.
10. Reconcile against partner reports and provide dispute/reversal workflows.

## Availability labels
Every catalogue item must have one of these server-controlled states:
- available: live and approved for this user, corridor, and transaction.
- temporarily_unavailable: provider outage or maintenance.
- coming_soon: roadmap only; no transaction action.
- not_eligible: user, account, or jurisdiction does not qualify.
- disabled_compliance: disabled pending legal, partner, or risk approval.
The frontend must not infer availability from a button or local configuration. The backend is authoritative.

## Rollout phases
### Phase 0 — Documentation and zero-cost sandbox
- Catalogue, service taxonomy, UI prototypes, API contracts, threat model, and test simulations.
- No real wallet balance, cash-in/out, live payment, or provider call.

### Phase 1 — Partner discovery and approvals
- Confirm exact BNR licensing/authorization and partner model.
- Obtain written partner product scope, APIs, test environment, tariffs, settlement model, safeguarding responsibilities, KYC/AML split, disputes, and service-level commitments.
- Verify each service and each network/corridor independently.

### Phase 2 — Core P2P and account services
- Implement provider-backed identity/account references, recipient resolution, transfer orchestration, double-entry ledger or partner-ledger integration, idempotency, notifications, statements, reconciliation, and support.
- Launch only after written approval and explicit owner authorization.

### Phase 3 — Airtime, bundles, bills, and merchants
- Add providers one at a time with contract tests, fee disclosure, settlement and reversal handling.

### Phase 4 — Cash agents, business, bulk, and bank rails
- Add approved partner channels, agent/merchant onboarding, KYB, limits, maker-checker, and settlement reconciliation.

### Phase 5 — Remittance, savings, credit, cards, and ticketing
- Add only after all country, product, issuer, lender, remittance, and regulatory permissions are confirmed.

## Release blockers
No live feature may be enabled until:
- BNR/legal route and provider authorization are confirmed in writing.
- Partner contract and API permissions cover the exact service.
- KYC/AML/CFT, sanctions, safeguarding, complaints, privacy, and records controls are operational.
- Provider fee and zero-fee subsidy economics are approved.
- Double-entry ledger, idempotency, concurrency controls, reconciliation, refunds/reversals, disputes, and audit trails pass tests.
- Security review, penetration test, incident response, backup/recovery, and monitoring are complete.
- Explicit owner approval is recorded for the specific live integration and any cost.

## Current truthful status
This document expands the planned catalogue only. It does not implement or enable any live mobile-money feature. Nkwasibwe Pay remains sandbox/documentation-only in the current development state. No live customer wallet, deposit, withdrawal, P2P transfer, remittance, loan, savings, card, merchant settlement, or payout is claimed to exist.