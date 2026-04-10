# 004 - Auth and Access

Status: todo
Owner: unassigned
Type: implementation
Phase: 3
Depends on: `003-thin-domain-services-invariants.md`
References:

- `.smithers/specs/plan.md` section 6
- `.smithers/specs/design.md` sections 23 and 29
- `.smithers/specs/prd.md` sections 5 and 30

## Goal

Implement the actor model, local trusted mode, authenticated mode hooks, API keys, company permissions, invites, and route/service authorization helpers.

## Scope

- Implement actor types: none, board, agent, plugin, system.
- Implement local trusted board actor.
- Implement authenticated board session adapter.
- Implement board API keys.
- Implement agent API keys with hashed storage.
- Implement local agent JWT creation/verification for Smithers agent subprocesses or tools that call back into product APIs.
- Implement company memberships and permission grants.
- Implement invites and join requests.
- Implement board claim flow.
- Implement authenticated/private/public deployment mode policy.
- Implement trusted-origin guard for browser board mutations.
- Implement private-hostname guard for authenticated private exposure.
- Implement authorization helpers for compatibility routes and services.

## Out of Scope

- Full UI onboarding.
- Public SaaS RBAC beyond the PRD.
- Rate limiting, except where needed for tests.

## Implementation Notes

- Auth context must flow into Smithers `ctx.auth` for workflows.
- Agent actors always belong to exactly one company.
- Pending-approval and terminated agents cannot authenticate for work.
- Plugin actors are capability-scoped.
- Local trusted mode must remain low-friction and not require login.

## Acceptance Criteria

- Local trusted mode can mutate as the implicit board.
- Authenticated mode requires a valid session or board API key for board mutations.
- Agent keys authenticate only their company and allowed scopes.
- Company membership and permission checks are enforced consistently.
- Board claim, invite, join request, and CLI auth challenge state transitions are represented.
- Cross-company reads/writes are rejected.

## Verification

- Board auth tests.
- Agent auth tests.
- Board API key hashing/revocation tests.
- Company permission tests.
- Private hostname guard tests.
- Trusted-origin mutation guard tests.
