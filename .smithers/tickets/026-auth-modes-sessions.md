# 026 - Authenticated Deployment Mode and Sessions

Status: todo
Owner: unassigned
Type: implementation
Phase: tier-2
Depends on: 004

## Goal

Implement authenticated deployment mode with real user sessions, board API keys, agent JWT, invites, and access control guards.

## Scope

- Authenticated mode: require login for board access
- User registration: email + password (hashed with bcrypt/scrypt)
- Session management: create session on login, validate on each request, expire after TTL
- Board API keys: generate `pcp_board_` prefixed keys, SHA256 hash at rest
- Agent JWT: issue JWTs for agent subprocesses calling back to the API
- Board claim flow: first user becomes instance admin
- CLI auth challenge: generate challenge code, approve/deny from board UI
- Invite system: generate invite tokens with TTL, validate on accept, create membership
- Join requests: agent/human join requests with approve/reject flow
- Trusted-origin guard: browser board mutations require matching Origin/Referer header
- Private hostname guard: reject requests from unknown hostnames in private mode
- Permission enforcement: centralized check against permission_grants table
- Company membership scoping: verify user has membership before company access

## Features Covered

- BOARD_AUTHENTICATION_BETTER_AUTH
- BOARD_AUTHENTICATION_DEPLOYMENT_MODES
- BOARD_AUTHENTICATION_TRUSTED_ORIGINS
- BOARD_API_KEYS
- CLI_AUTHENTICATION_CHALLENGE_RESPONSE
- INVITE_TOKEN_GENERATION
- INVITE_TYPES
- INVITE_ALLOWED_JOIN_TYPES
- INVITE_BASED_USER_ONBOARDING
- COMPANY_JOIN_REQUESTS
- COMPANY_JOIN_REQUEST_APPROVAL_REJECTION
- MEMBER_PERMISSION_MANAGEMENT_RBAC
- PERMISSION_KEYS
- PRINCIPAL_PERMISSION_GRANTS
- BOARD_CLAIM_OWNERSHIP_VERIFICATION
- AGENT_JWT_AND_API_KEY_AUTH
- COMPANY_MEMBER_ACCESS_SCOPING
- SESSION_REVOCATION
- BOARD_MUTATION_GUARD
- PRIVATE_HOSTNAME_GUARD

## Verification

- Test: sign up, sign in, verify session returned
- Test: invalid credentials return 401
- Test: expired session returns 401
- Test: board API key authenticates successfully
- Test: agent API key can only access own company
- Test: cross-company access denied
- Test: invite flow: generate, accept, verify membership created
- Test: CLI auth challenge: create, approve, verify
