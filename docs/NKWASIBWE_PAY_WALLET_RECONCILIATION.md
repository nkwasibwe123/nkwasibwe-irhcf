# Nkwasibwe Pay — wallet and revenue reconciliation findings

Reviewed: 2026-12-30

## Canonical commercial rule already present on main

The repository's `docs/FREE_CHAT_AND_PREMIUM_TASKS_POLICY.md` and `backend/core/premium-pricing.js` define the intended premium-task allocation:

- User price = verified/bounded service cost × 5.
- Developer/owner = 80% of gross premium amount (4× cost).
- Service Fund = 20% of gross premium amount (1× cost).
- Store integer minor units; allocations must reconcile exactly.
- This is an accounting allocation first. Actual split payout requires an approved provider capability and verified recipients.
- Ordinary chat remains free; no paid provider use or infrastructure charge without explicit approval.

The existing pricing helper returns `developerShareMinor` and `serviceFundShareMinor` and its tests verify the 80/20 split.

## Critical mismatch in credits PRs #497 and #498

The credits implementation in `credits-wallet-payment-complete` currently uses a different economic meaning:

- `allocatePaymentMinor()` assigns 20% of the gross purchase to the user's service-credit wallet.
- It assigns the remaining 80% to the developer revenue ledger.
- It does not create the required 20% Service Fund allocation as a distinct beneficiary ledger.

This is not interchangeable with the premium-task policy. Do not merge or reuse this allocation as the final premium-task settlement model without an explicit product decision. A user's prepaid service-credit balance is a liability/entitlement, not automatically the Service Fund's 20% revenue share.

## Required canonical model

Keep these concepts separate:

1. **Customer payment**: gross amount collected and provider fees/taxes recorded separately.
2. **Service Fund allocation**: 20% of the accepted premium quote under the existing policy, recorded as a distinct fund ledger liability/accrual.
3. **Developer allocation**: 80% of the accepted premium quote, recorded as a distinct developer revenue accrual.
4. **Customer service entitlement**: if prepaid credits are retained, represent them as a separately priced entitlement/liability with explicit terms. Do not silently treat the 20% Service Fund share as user credits.
5. **Actual payouts**: only after provider settlement, recipient verification, reconciliation, and explicit approval.

If prepaid credits are used to pay for future premium tasks, define a separate purchase/credit product and its accounting treatment. It must not change the 5× premium quote split.

## Existing branch topology risk

The credits branches `credits-wallet-payment-complete`, `credits-wallet-payment-final`, `credits-wallet-payment-foundation`, and `credits-wallet-payment-validation` have diverged histories. The complete branch is 58 commits ahead and 168 behind `main` in the observed comparison. Do not merge the branch wholesale or cherry-pick broad commits into the newer Nkwasibwe Pay PR stack without a clean rebase and file-by-file conflict review.

The current Nkwasibwe Pay PR #610 is stacked on PR #609. Keep both draft and do not deploy/merge while the base and accounting model are unresolved.

## Next engineering sequence

1. Preserve the main-branch premium pricing contract and add a dedicated Service Fund accrual ledger with immutable quote/payment references.
2. Review the credits wallet as an optional customer entitlement only; do not reuse its 20%-to-user allocation as Service Fund revenue.
3. Reconcile shared Flutterwave webhook dispatch so Market orders, premium-task payments, and optional credit purchases use distinct reference namespaces and independently verified settlement handlers.
4. Make settlement idempotent across provider transaction ID, immutable transaction reference, quote ID, user ID, currency, and exact amount.
5. Ensure quote acceptance and task reservation are durable before execution; no paid task starts until provider verification or a valid, explicitly authorized credit debit is complete.
6. Add reversal/refund/dispute journal entries without editing historical ledger rows.
7. Add PostgreSQL integration tests for exact 80/20 allocation, duplicate/replayed callbacks, cross-user references, amount/currency mismatch, concurrency, refund reversals, and full reconciliation.
8. Only after all technical tests pass, complete legal/provider/security release gates. Do not enable live payments or paid services during development.

## Safety

No real funds are moved by this review. No secrets were accessed or changed. No deployment, merge, paid service, or live payment was attempted.
