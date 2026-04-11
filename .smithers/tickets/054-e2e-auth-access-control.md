# 054 - E2E Playwright: Auth & Access Control

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 004, 026, 040
References:

- `.smithers/specs/features.md` — AUTH_AND_ACCESS_CONTROL group
- `tests/e2e-browser/onboarding.spec.ts` — only covers first-run onboarding, not auth flows

## Goal

Add Playwright browser tests covering authentication, authorization, invite-based onboarding, permission management, and session lifecycle.

## Gap Analysis

The existing `onboarding.spec.ts` covers first-run company creation only. No existing test covers:

- Email/password sign-in flow (AUTH_EMAIL_PASSWORD_SIGN_IN)
- Board authentication deployment modes (BOARD_AUTHENTICATION_DEPLOYMENT_MODES)
- Invite token generation and invite-based user onboarding (INVITE_TOKEN_GENERATION, INVITE_BASED_USER_ONBOARDING)
- Invite link generation with TTL (INVITE_LINK_GENERATION_WITH_TTL)
- Company join requests and approval/rejection UI (COMPANY_JOIN_REQUESTS, COMPANY_JOIN_REQUEST_APPROVAL_REJECTION)
- Member permission management RBAC UI (MEMBER_PERMISSION_MANAGEMENT_RBAC)
- Session revocation (SESSION_REVOCATION)
- Instance admin promotion (INSTANCE_USER_ROLES, AUTH_FIRST_USER_INSTANCE_ADMIN_PROMOTION)

## Spec File

`tests/e2e-browser/auth-access-control.spec.ts`

## Tests to Write

1. **Sign-in flow** — visit login page, enter credentials, land on dashboard
2. **Invalid credentials rejection** — wrong password shows error, does not redirect
3. **Invite-based onboarding** — create invite via API, visit invite link, complete onboarding
4. **Company join request** — user requests to join, admin sees request, approves it
5. **Company join rejection** — admin rejects a join request, user sees rejection
6. **Permission management** — admin grants/revokes permission keys, UI reflects changes
7. **Session logout** — user logs out, cannot access protected pages
8. **Instance admin promotion** — first user gets instance_admin role, verified in settings

## Verification

All tests pass in `npx playwright test tests/e2e-browser/auth-access-control.spec.ts`.
