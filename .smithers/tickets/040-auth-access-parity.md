# 040 - Auth and Access Control Parity

Status: todo
Owner: auth-access
Type: remediation
Phase: review-remediation
Depends on:

- 032
- 034
- 035

References:

- `.smithers/reports/2026-04-11-paperclip-smithers-diff-report.md`
- `apps/server/src/api/compatibility-routes/auth-routes.ts`
- `apps/server/src/api/compatibility-routes/access.ts`
- `paperclip/server/src/agent-auth-jwt.ts`
- `paperclip/server/src/board-claim.ts`
- `paperclip/server/src/__tests__/agent-auth-jwt.test.ts`
- `paperclip/server/src/__tests__/board-mutation-guard.test.ts`
- `paperclip/server/src/__tests__/private-hostname-guard.test.ts`
- `paperclip/server/src/__tests__/invite-*.test.ts`
- `paperclip/cli/src/__tests__/board-auth.test.ts`

## Original Paperclip Source Areas

- `paperclip/server/src/agent-auth-jwt.ts`
- `paperclip/server/src/board-claim.ts`
- `paperclip/server/src`
- `paperclip/cli/src`

## Parity Test Sources

- `paperclip/server/src/__tests__/agent-auth-jwt.test.ts`
- `paperclip/server/src/__tests__/board-mutation-guard.test.ts`
- `paperclip/server/src/__tests__/private-hostname-guard.test.ts`
- `paperclip/server/src/__tests__/invite-*.test.ts`
- `paperclip/cli/src/__tests__/board-auth.test.ts`
- `paperclip/tests/release-smoke/docker-auth-onboarding.spec.ts`

## Goal

Restore Paperclip's authenticated deployment behavior, board bootstrap, agent auth, invite flows, permission model, and hostname guards.

## Scope

- Restore Better Auth compatible session behavior or an approved drop-in with the same API contracts.
- Restore local trusted and authenticated deployment modes.
- Restore first-user instance admin promotion and board claim/bootstrap flows.
- Restore board API keys, CLI auth challenge/approval, and session revocation.
- Restore agent JWT and API key authentication, including environment propagation to agent processes.
- Restore invite tokens, invite defaults, join requests, join approvals, claim secrets, and onboarding info endpoints.
- Restore membership roles, permission grants, scoped permissions, and company access checks.
- Restore board mutation guard, trusted origins, allowed hostnames, and private hostname guard.
- Ensure auth behavior is shared by UI, CLI, MCP, plugin host, and agent callbacks.

## Acceptance Criteria

- Auth routes match original Paperclip response contracts and cookie/session behavior.
- Board mutations are blocked when origin/hostname rules fail.
- Cross-company access is denied in all route families and external interfaces.
- Agent callbacks authenticate with JWT/API key and cannot escape their company scope.
- Invite and join flows match original Paperclip tests.

## Verification

- Port auth, invite, board mutation, private hostname, CLI auth, and agent JWT tests from original Paperclip.
- Run Docker auth onboarding smoke from `paperclip/tests/release-smoke/docker-auth-onboarding.spec.ts`.
- Run manual local trusted and authenticated mode smoke checks.
