# 097 - E2E Vitest: Middleware & Infrastructure

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
References:

- `.smithers/specs/features.md` — MIDDLEWARE_AND_INFRASTRUCTURE group

## Goal

Add vitest e2e tests for middleware behaviors: Prometheus metrics, hostname guard, mutation guard, request logging, and body validation.

## Gap Analysis

auth-access.test.ts tests auth middleware. No tests for Prometheus metrics endpoint, private hostname guard, board mutation guard, or request logging with redaction.

## Test File

`apps/server/e2e/middleware-infrastructure.test.ts`

## Features to Cover

- PROMETHEUS_METRICS_ENDPOINT — /metrics endpoint returns Prometheus format
- PRIVATE_HOSTNAME_GUARD — reject requests from non-whitelisted hosts
- BOARD_MUTATION_GUARD — block mutations when board is in read-only mode
- HTTP_REQUEST_LOGGING_WITH_REDACTION — sensitive data redacted from logs
- REQUEST_BODY_VALIDATION — invalid request bodies return 400

## Tests to Write

1. **Prometheus metrics** — GET /metrics returns valid Prometheus text format
2. **Request body validation** — POST with invalid body returns 400 with error details
3. **Board mutation guard** — with guard active, mutations return 403
4. **Request logging redaction** — requests with sensitive headers don't leak in logs

## Verification

All tests pass in `npx vitest run --config apps/server/vitest.e2e.config.ts apps/server/e2e/middleware-infrastructure.test.ts`.
