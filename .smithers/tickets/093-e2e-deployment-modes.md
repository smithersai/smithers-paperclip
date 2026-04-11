# 093 - E2E Vitest: Deployment Modes

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 016
References:

- `.smithers/specs/features.md` — DEPLOYMENT group (6 features)

## Goal

Add vitest e2e tests for deployment mode behaviors: local, Docker, cloud exposure modes, and hostname whitelisting.

## Gap Analysis

health.test.ts returns deployment mode info but does not test mode-specific behavior. No tests verify that deployment modes affect routing, auth requirements, or hostname restrictions.

## Test File

`apps/server/e2e/deployment-modes.test.ts`

## Features to Cover

- DEPLOYMENT_MODE_LOCAL — local mode behavior (relaxed auth)
- DEPLOYMENT_MODE_DOCKER — Docker mode behavior
- DEPLOYMENT_MODE_CLOUD — cloud mode behavior (strict auth)
- DEPLOYMENT_EXPOSURE_PRIVATE — private exposure restricts access
- DEPLOYMENT_EXPOSURE_PUBLIC — public exposure allows access
- DEPLOYMENT_EXPOSURE_LOCALHOST — localhost-only binding
- PRIVATE_MODE_HOSTNAME_WHITELIST — hostname whitelist enforcement

## Tests to Write

1. **Local mode defaults** — verify local trusted mode allows unauthenticated access
2. **Deployment mode in health** — verify health endpoint reflects configured mode
3. **Private exposure hostname guard** — verify private mode rejects non-whitelisted hostnames
4. **Hostname whitelist CRUD** — add/remove hostnames, verify enforcement changes

## Verification

All tests pass in `npx vitest run --config apps/server/vitest.e2e.config.ts apps/server/e2e/deployment-modes.test.ts`.
