# HAND OF GOD Owner Consent Runtime

This module models explicit owner-approved, narrowly scoped grants.

## Controls
- A configured owner identity must explicitly approve each grant.
- Grants bind a requester, resource, allowed action set, explicit target IDs and scope.
- Grants have bounded expiry, can be revoked by the owner, and are checked at use time.
- Authorization fails closed on missing grants, mismatched actor/resource/action/target, revoked grants and expired grants.
- Grant issue, expiry and revocation create sequenced audit events.

## Integration requirements
This is not an authentication provider or an external connector. The host application must authenticate the owner and requester, pass trustworthy identity claims, persist grants and audit records securely, and call `authorize` immediately before each protected operation. Do not trust client-supplied ownerApproved/approvedBy fields without server-side session authorization. Production persistence must be transactional and audit storage append-only. Use least privilege and do not issue broad wildcard targets.

The module does not enable hacking, privilege escalation, bypassing external controls, or access without the resource owner's authorization. No password or secret is stored here.
