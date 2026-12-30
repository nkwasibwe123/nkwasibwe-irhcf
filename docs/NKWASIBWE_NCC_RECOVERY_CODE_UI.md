# NCC Recovery Code UI

## Browser behavior

The Friends page now includes a recovery-code panel that:
- requires an authenticated IRHCF bearer token;
- requires an explicit checkbox and a second confirmation before replacing codes;
- calls POST /api/payments/nkwasibwe-pay/ncc/device-recovery/codes/issue with confirmReplace=true;
- requests no-store and does not write recovery codes to localStorage, sessionStorage, or IndexedDB;
- displays returned plaintext codes once in the current page, supports user-initiated clipboard copy, and clears its in-memory copy on pagehide or when the user hides the panel.

Users must save codes in a secure offline location. Clipboard contents are controlled by the user/device and may remain after the page clears its in-memory copy.

## Not enabled in production

The recovery route factory is not mounted in backend/server.js and the UI endpoint therefore is not live yet. The UI reports that the recovery code service is not connected if the route is unavailable. Do not tell users that recovery is active until server composition, route mounting, schema initialization, identity proof, and end-to-end recovery tests are complete.

The UI currently prepares code issuance only. It does not yet implement replacement-device key enrollment, cooldown display/handling, Google OAuth popup handoff, or password re-authentication.
