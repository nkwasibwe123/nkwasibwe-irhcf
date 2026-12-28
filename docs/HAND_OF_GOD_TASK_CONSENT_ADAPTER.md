# HAND OF GOD task activation consent adapter

`createTaskActivationConsentAdapter({ consentRepository })` resolves owner-approved activation grants from the PostgreSQL consent repository.

It fails closed unless a grant is:
- active in PostgreSQL;
- issued to the exact authenticated requester ID;
- scoped to resource `hand_of_god_task`;
- authorized for action `run_authorized_test`;
- bound to the exact task ID in `target_ids`.

The adapter then calls the consent repository's transactional `authorize()` method immediately before activation. That method rechecks active state and expiry under a row lock and records the authorization decision. The returned grant ID is written into the collaboration task audit event.

No wildcard task target is accepted. Client-supplied `approved: true` is not used. If the database is unavailable, no activation is authorized.

This adapter does not issue grants or expose an approval UI/API. The owner-facing grant issue/revoke flow remains a separate host integration task.
