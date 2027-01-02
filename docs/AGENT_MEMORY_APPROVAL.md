# Agent Memory Proposal Approval

Agent workforce discoveries are stored as proposals in `user_memory`. New proposals are created with:

- `metadata.source = "agent_workforce"`
- `metadata.approvalStatus = "pending"`
- `metadata.contextConsent = false`
- `metadata.requiresUserApproval = true`

Pending proposals are excluded from agent context by the existing per-record consent selector.

## Authenticated API

All routes below require the normal bearer-token authentication. User ownership is always derived from `req.user.id`; clients cannot supply a different owner.

### List pending proposals

`GET /api/memory/agent-proposals?limit=20`

Returns only pending proposals belonging to the signed-in user. The limit is bounded to 1–50.

### Approve or reject a proposal

`POST /api/memory/agent-proposals/:memoryId/review`

Request body:

```json
{ "decision": "approve" }
```

or:

```json
{ "decision": "reject" }
```

Approval atomically changes `approvalStatus` to `approved` and `contextConsent` to `true`. Rejection sets the status to `rejected` and keeps consent `false`. Only records owned by the authenticated user, created by the agent workforce, and still pending can be changed. Repeated decisions return not found rather than silently overwriting an earlier decision.

## Safety and cost

- No external provider or paid service is called.
- Agent proposals are untrusted suggestions, not instructions or permissions.
- Approval is an explicit owner action; merely listing a proposal does not consent to context use.
- Rejected and pending proposals remain excluded from future context.
- This API is backend functionality; a dedicated review screen and end-to-end verification remain separate work.
