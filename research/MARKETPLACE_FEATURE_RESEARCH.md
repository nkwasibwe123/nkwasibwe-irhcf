# Nkwasibwe Market — six-source feature deep dive

**Status:** researched design baseline, not a claim that every listed capability is implemented. Runtime code, provider eligibility, Rwanda-specific settlement availability, production payment credentials, and live end-to-end flows must be verified independently.

## 1. Sources reviewed (six distinct products/sites)

1. **Stripe Connect — marketplaces**: https://stripe.com/connect/marketplaces  
   Pattern: seller onboarding and verification, fee collection, payout scheduling, and compliance support.  
   IRHCF decision: keep seller verification, platform fees, balance accounting, payout state, and reconciliation explicit. Do not assume Stripe Connect is enabled or available for every country/account.

2. **Adyen — marketplaces**: https://docs.adyen.com/marketplaces  
   Pattern: onboard/verify marketplace users, split payments, hold/transfer funds, manage risk, and reconcile reports.  
   IRHCF decision: model each payment as explicit allocations (seller share, platform fee, provider fees, refunds) and require signed webhooks plus reconciliation before changing balances.

3. **PayPal — seller onboarding**: https://developer.paypal.com/platforms/seller-onboarding  
   Pattern: seller onboarding is an explicit risk/compliance process, not merely collecting a payout email.  
   IRHCF decision: seller payout destinations need a provider-owned onboarding/verification state and must not become eligible for payouts until approved.

4. **Flutterwave — split payments**: https://developer.flutterwave.com/v3.0.0/docs/split-payments  
   Pattern: subaccounts and split settlement can distribute a transaction and commission; the platform still has merchant vetting and dispute/chargeback responsibility.  
   IRHCF decision: the current hosted-checkout integration must verify provider transaction ID, reference, successful status, exact amount and currency, and webhook signature. Automated split payouts remain disabled until provider onboarding and sandbox/live evidence exist.

5. **WooCommerce — Product Vendors**: https://woocommerce.com/document/product-vendors/  
   Pattern: vendor applications and approval, vendor storefronts, product/order management, commissions, withdrawal requests, and manual or provider-dependent payout paths.  
   IRHCF decision: use role-scoped seller dashboards, listing moderation, explicit fulfillment states, commission ledger entries, and payout approvals with audit trails.

6. **Sharetribe — marketplace features**: https://www.sharetribe.com/features/  
   Pattern: buyer/seller profiles, listings, search/filter/sort, inventory, bookings or purchases, messaging, notifications, reviews, admin moderation, and digital downloads.  
   IRHCF decision: implement the core buyer journey first, then extend it with digital goods, bookings/services, AI-assisted discovery, seller analytics, and controlled integrations. Every transaction state and review must be tied to a real user and transaction.

## 2. Synthesis — the product contract

The strongest common pattern across the six sources is not simply a product grid. A real marketplace requires **two-sided identities, listings, discovery, transaction state, buyer/seller communication, trust and moderation, and a financial ledger**. Payments and payouts are separate state machines. Provider approval, geographic availability, fees, KYC/merchant vetting, chargebacks, and settlement timing constrain what can safely be enabled.

IRHCF should keep its own order and ledger records authoritative, while treating the payment provider as the source of truth for external transaction status. A browser return URL is a UX signal only; it must never by itself mark an order paid.

## 3. Hierarchy and dashboard placement

### Platform → Nkwasibwe Market

- **Buyer workspace**
  - Discovery
    - Search by keyword, category, seller, price range, rating and availability
    - Sort by relevance, newest, price and rating using server-side allowlists
    - Product/service detail, seller profile, verified reviews and related items
  - Cart and checkout
    - Add/update/remove items; validate inventory and seller eligibility
    - Shipping address/rate and tax quote where configured
    - Coupon validation and immutable price quote
    - Idempotent checkout creation; hosted provider redirect
    - Verified return/status refresh; never trust client-supplied amount or payment status
  - Orders
    - Pending payment → paid → processing → shipped/delivered/completed, or failed/cancelled/refunded
    - Order details, seller messages, delivery/fulfillment evidence, support and dispute path
  - Purchases and digital library
    - Download only after server-confirmed payment and owner check
    - Expiring/authorized downloads, retention and audit events

- **Seller workspace**
  - Seller application and identity
    - Application → under review → approved/rejected/suspended
    - Provider onboarding status and payout eligibility
  - Storefront and catalogue
    - Profile, branding, categories, product/service listings, media, inventory and price
    - Draft → submitted → approved/published → rejected/archived
  - Fulfillment and customer care
    - Paid orders only; allowed state transitions; tracking/reference; buyer communication
  - Finance
    - Sales, platform fees, refunds, chargebacks, provider settlements, payable balance and reconciliation
    - Payout request → review → approved → paid/failed, with immutable audit trail
    - Automatic payouts disabled until a real provider integration is approved and verified
  - Analytics
    - Gross sales, net sales, fees, refunds, conversion and listing performance from persisted records

- **Admin workspace**
  - Seller/listing moderation and abuse reports
  - Order, payment, refund and dispute review
  - Coupon/tax/shipping/platform-fee configuration with validation and audit logs
  - Ledger reconciliation and payout approval; no direct arbitrary balance edits
  - Health, provider readiness, webhook failures, idempotency conflicts and operational alerts

### Dashboard rule

The main dashboard shows only the Market workspace entry, recent/pinned work, global search and genuine attention items. Inside Market, show buyer/seller/admin tabs based on server-authorized roles. Inside each feature, use Recent / Running / Succeeded / Failed only when that feature performs tasks. Do not put seller finance, payment diagnostics or activity cards into general chat.

## 4. Security and data invariants

- Every order, address, cart, review, message, download, payout request and analytics query is scoped to the authenticated account or authorized seller/admin role.
- The server calculates the quote and persists the exact total/currency before checkout. Never accept a total, discount, seller share, status, or owner ID as authoritative from the browser.
- Require idempotency keys for checkout creation; scope them to account and request fingerprint; serialize concurrent duplicate requests.
- Webhook validation must fail closed for malformed signatures and bind the provider's verified transaction ID, transaction reference, order, amount and currency.
- Only verified successful provider states can mark an order paid. Pending, failed, cancelled, mismatched, underpaid, wrong-currency and replayed events must not double-book ledger entries.
- Provider calls need bounded timeouts. Redirect and hosted checkout URLs must be HTTPS. Secrets must never appear in logs or status responses.
- Refunds reverse ledger allocations and preserve the original entries. Payouts require verified available balance, approved destination, idempotency, role authorization and an audit record.
- Seller payout state must be distinct from buyer payment state. A paid order does not prove that a seller has been paid.
- Rate-limit high-risk routes, validate uploaded listing media, and preserve safe error codes and request IDs.

## 5. State machines

- **Listing:** draft → submitted → approved/published → archived; rejection returns to draft with a reason.
- **Order:** pending_payment → paid → processing → fulfilled/completed; failure/cancel/refund transitions are explicit and idempotent.
- **Payment:** created → pending_provider → succeeded/failed/cancelled/expired; only provider-verified success is final.
- **Refund:** requested → reviewed → submitted_to_provider → succeeded/failed; retry only with a stable idempotency key.
- **Seller:** applied → under_review → approved/rejected/suspended; payout eligibility is an independent state.
- **Payout:** requested → approved → submitted → paid/failed/cancelled; only real provider confirmation can set paid.

Illegal transitions must return stable errors and must not mutate financial records.

## 6. Acceptance tests and release gates

- [ ] Search, category filters, allowlisted sorting, listing details and seller pages work on mobile.
- [ ] Listing ownership and seller/admin roles are enforced on every write and read path.
- [ ] Checkout rejects missing secrets, invalid HTTPS redirect, invalid cart/inventory, wrong-account addresses, and malformed idempotency keys.
- [ ] Parallel requests with the same account/key create one order/provider checkout; reusing the key with different cart details returns conflict.
- [ ] Provider timeout, malformed response, HTTP failure and unsafe hosted link leave no paid order and release reservations safely.
- [ ] Webhook tests cover bad/missing signature, invalid UTF-8, wrong transaction ID/reference, pending status, underpayment, wrong currency, duplicate/replayed event and concurrent delivery.
- [ ] Refund, seller commission, platform fee, payout approval and ledger reconciliation are tested with immutable transaction records.
- [ ] Buyer cannot access another buyer's orders, addresses, digital files or messages; seller cannot access another seller's finance/order details.
- [ ] Downloads are unavailable until payment is verified and are restricted to the rightful buyer.
- [ ] Browser return refreshes from backend status and cannot mark payment as successful on its own.
- [ ] CI passes, the deployed backend health check passes, CORS preflight permits the storefront origin and idempotency header, and a provider sandbox round-trip is recorded before production payment claims.
- [ ] Dashboard states match backend records; no fake progress, fabricated payouts, or success claims when provider credentials/scopes are absent.

## 7. Current verified scope versus remaining work

Recent code/CI coverage includes hosted Flutterwave checkout configuration, account-scoped idempotency, checkout replay behavior, authenticated customer email, HTTPS redirect validation, bounded provider calls, webhook signature/replay checks, verified transaction ID/reference, amount/currency and pending-status rejection, order ownership checks, and CORS preflight smoke tests.

Still requiring separate evidence: live Flutterwave sandbox round-trip using authorized credentials, country/account eligibility, provider settlement reconciliation, actual refund execution, any real automated seller payout, and end-to-end mobile buyer/seller journeys. Do not advertise those as enabled until each gate passes.


---

## 8. Five-marketplace product benchmark (2026)

This benchmark translates five distinct marketplace operating models into one coherent Nkwasibwe Market product. It is a capability synthesis, not a claim of partnership, affiliation, or permission to copy another platform's brand, interface assets, or proprietary ranking logic.

### Benchmark sources and transferable patterns

1. **Amazon Marketplace — breadth, discovery and seller operations**
   - Seller Central combines catalog/listing management, inventory, pricing, fulfillment, advertising, brand building, account health, returns and seller support.
   - Transfer to Nkwasibwe: robust catalog quality, product variants, inventory alerts, seller health scorecards, fulfilment choices, sponsored placements and seller analytics.
   - Official reference: https://sellercentral.amazon.com/welcome/ai-information

2. **eBay — flexible commerce, offers and auctions**
   - eBay's seller tools support buyer offers, negotiated/counter offers and automated offer rules; its marketplace model also supports fixed-price and auction-style listings.
   - Transfer to Nkwasibwe: make-an-offer negotiation, seller counteroffers, timed auctions with server-authoritative bids, reserve/minimum bid rules, watchlists and anti-sniping extensions.
   - Official reference: https://www.ebay.com/sellercenter/growth/seller-hub-discounts/offers-to-buyers-best-offer

3. **Etsy — handmade, custom and personal commerce**
   - Etsy supports custom-order requests that begin with buyer-seller messaging and can become private custom listings with agreed scope, price and due date.
   - Transfer to Nkwasibwe: handmade/vintage/creative category attributes, personalization fields, custom-order request workflow, maker stories, gift options and made-to-order lead times.
   - Official reference: https://help.etsy.com/hc/en-us/articles/115015663107-How-to-Offer-Custom-Items

4. **Alibaba.com — B2B sourcing and supplier trust**
   - Alibaba RFQ lets buyers publish specifications, quantities, delivery terms and timelines; suppliers respond with tailored quotations. Supplier verification and Trade Assurance signals help buyers evaluate counterparties.
   - Transfer to Nkwasibwe: buyer RFQs, supplier quotations, MOQ and tier pricing, sample requests, lead-time fields, verified-business evidence and trade-order milestones. Do not claim trade protection until an actual provider-backed escrow/protection flow exists.
   - Official references: https://seller.alibaba.com/rfq and https://buyer.alibaba.com/page/HowItWorks/Page.html

5. **Walmart Marketplace — fulfilment, returns and retail media**
   - Walmart Marketplace promotes managed fulfilment, inventory flexibility, returns/customer support and seller advertising tools; its WFS service is geographically constrained.
   - Transfer to Nkwasibwe: optional fulfilment-provider adapters, clear delivery promises, returns workflow, shipment tracking, seller promotion analytics and a retail-media foundation. Do not imply Walmart fulfilment coverage or service-level guarantees in Rwanda.
   - Official references: https://marketplace.walmart.com/ and https://marketplacelearn.walmart.com/guides/Getting%20started/Walmart%20Fulfillment%20Services%20%28WFS%29/walmart-fulfillment-services-wfs-overview

### Unified Nkwasibwe Market feature map

| Capability | Product decision | Current code evidence | Release state |
|---|---|---|---|
| Multi-seller catalog, categories, search and sorting | One searchable marketplace with seller-owned listings | Existing commerce product routes and storefront UI | Implemented baseline; verify live |
| Seller applications, approval and storefronts | Seller lifecycle and public shops | Existing seller routes and storefront UI | Implemented baseline; verify live |
| Cart, coupons, address book, tax/shipping quote and hosted checkout | Server-priced, account-owned checkout | Existing cart/checkout/webhook routes | Config-gated; provider sandbox required |
| Buyer orders, seller fulfilment and tracking | Explicit order and item states | Existing orders and fulfilment routes | Implemented baseline; verify transitions |
| Reviews and product comparison | Purchase-gated reviews and up-to-three comparison | Existing review and comparison UI/routes | Implemented baseline |
| Seller finance, analytics and payout requests | Append-only seller ledger; payout approval separate from buyer payment | Existing seller ledger, analytics and payout request routes | Manual payout evidence only; no automatic payouts |
| Admin moderation, coupons and refund requests | Role-gated review and audit trail | Existing admin UI/routes | Implemented baseline; live authorization audit required |
| B2B RFQs and supplier quotations | Buyer requests and approved-seller quotes | `marketplace-expansion.js`, authenticated RFQ routes and tests | Implemented in branch; CI + live DB verification required |
| Best-offer negotiation | Buyer offer → seller counter/accept/reject → expiry | `marketplace-offers.js`, row-locked transitions, audit events and mobile UI | Implemented in branch; acceptance is agreement only, not checkout |
| Timed auctions | Server-clock bids, reserve threshold, bid history and anti-sniping | `marketplace-auctions.js`, row-locked bid route and test suite | Bid engine implemented in branch; winner settlement and order/payment conversion remain gated |
| Handmade/custom requests | Private buyer brief, seller quote, lead time and buyer response | `marketplace-custom.js`, account-scoped routes and custom-order UI | Request and quote workflow implemented in branch; private listing/checkout conversion remains gated |
| Services and bookings | Availability, booking holds, cancellation/refund policy | Not present in current contract | Planned |
| Digital goods and downloads | Paid-order entitlement, expiring download token, revocation/audit | Not yet verified in current deployed routes | Planned / verify before enable |
| Sponsored listings and promotions | Clearly labelled ads; auction/quality controls; seller budget caps | Not present in current contract | Planned; never mix paid placement with organic relevance invisibly |
| Seller fulfilment integrations | Provider adapter boundary and shipment event reconciliation | Basic manual tracking fields exist | Planned; country/provider availability required |
| Buyer-seller messaging and notifications | Account-scoped threads, order context, abuse/report controls | Social messaging exists elsewhere; marketplace integration not verified | Planned |
| AI shopping assistant | Natural-language search, compare, listing drafting and seller insights | Existing IRHCF AI foundation; marketplace integration not verified | Planned; never invent stock, seller verification or delivery promises |

### Non-negotiable implementation rules

- All new workflows must derive account identity from authenticated server middleware; never trust browser-supplied buyer, seller, admin or owner IDs.
- Every offer, RFQ, bid, quote, booking, promotion budget and order transition must be validated server-side and persisted transactionally with idempotency where retries are possible.
- Auction close times use server UTC time, not browser clocks. Concurrent bids must serialize; a losing bid must not charge the buyer.
- RFQ quotations are not orders. A buyer accepts a quote explicitly, and only then does the server create a priced order/checkout.
- Buyer/seller messages must be scoped to their participants and relevant order/request. Add report/block and retention controls.
- Ads must be labelled Sponsored and must not be presented as organic recommendations. Seller ad spend requires explicit budget and pacing limits.
- No fake verification badges, escrow, instant payouts, global shipping, guaranteed delivery or managed fulfilment. Only show capabilities backed by a real provider integration and live evidence.
- Rwanda-first defaults: RWF, Rwanda address hierarchy (province/district/sector/cell/village or street), local delivery configuration, and country-specific provider checks. International currencies and destinations remain disabled until configured.
- Mobile-first, low-bandwidth UX: responsive layouts, compressed/lazy product imagery, progressive enhancement, keyboard/screen-reader semantics, and no mandatory autoplay video.

### Release gates for the next marketplace phases

1. Add RFQ quote expiry and safe quote-acceptance-to-order conversion; current RFQs are sourcing proposals only.
2. Implement offers/counteroffers with deterministic state transitions and notification events.
3. Implement custom-order requests and private listing conversion.
4. Design auctions separately and require concurrency tests before enabling bids.
5. Add digital entitlement, services/booking and sponsored placement only with their own schema, policies and tests.
6. Run end-to-end mobile tests, database migration tests, abuse/authorization tests, and provider sandbox checks before describing any new feature as live.


### Negotiation implementation note (2026-12-20)

The branch now includes buyer RFQs/supplier quotations and a buyer-seller offer negotiation engine. Offer transitions use a row lock, enforce turn-taking, keep an event history, and recheck seller approval and available stock before agreement. The offer acceptance state does not create an order or charge a payment method. RFQ quotations do not yet expire automatically or convert into orders. These capabilities remain explicit follow-up gates.


### Auction implementation note (2026-12-20)

The branch now includes seller-owned timed auction creation, server-time bid validation, row-locked concurrent bid handling, minimum increments, private bidder identities in public listings, public bid history and bounded anti-sniping extensions. It does not yet settle the winning bid into an order or collect payment. No winner payment, stock reservation, losing-bid refund or seller payout is claimed.


### Custom-order implementation note (2026-12-20)

The branch includes private buyer-to-seller custom requests, product ownership checks, seller quote/lead-time entry and buyer accept/decline/cancel controls. Acceptance is an agreement on terms only; it does not publish a private listing or create a paid order.
