# Native Access Control Core

A dependency-free first-party authorization policy evaluator for IRHCF. It is an additive primitive and is not yet connected to route middleware or database-backed role assignments.

## Built-in roles
- guest: public profile reads
- member: own profile, sessions, conversations and files
- moderator: member capabilities plus report review and content moderation
- administrator: wildcard permissions (must only be assigned through separately secured owner/admin workflows)

## Permission model
Permissions use `resource:action[:scope]`. The evaluator supports exact grants, resource/action wildcards, explicit subject-bound policy rules and explicit deny-overrides. Ownership is only considered when the caller supplies both subject and resource-owner IDs; the module does not infer ownership from client-provided claims.

## Integration requirements before production use
1. Persist role assignments and policy rules with audited administrative changes.
2. Resolve roles from trusted server-side storage after authentication.
3. Apply authorization middleware at every protected route and test object-level access.
4. Define least-privilege admin bootstrap, separation of duties and recovery.
5. Add policy caching/invalidation and audit events without leaking sensitive data.

No route is switched to this evaluator by this PR. No database migration, merge or deployment is performed.
