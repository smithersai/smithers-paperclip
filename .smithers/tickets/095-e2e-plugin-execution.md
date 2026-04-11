# 095 - E2E Vitest: Plugin Execution & Workers

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 014, 024, 038
References:

- `.smithers/specs/features.md` — PLUGIN_EXECUTION group (15 features)

## Goal

Add vitest e2e tests for plugin job scheduling, tool dispatch, worker management, webhook handling, and sandbox isolation.

## Gap Analysis

plugin-system.test.ts covers basic install/enable/disable. No tests for job execution, tool registry, worker pools, or webhook delivery.

## Test File

`apps/server/e2e/plugin-execution.test.ts`

## Features to Cover

- PLUGIN_JOB_SCHEDULING — schedule plugin jobs
- PLUGIN_JOB_RUN_STATUS_TRACKING — track job run status
- PLUGIN_JOB_LOG_CAPTURE — capture job logs
- PLUGIN_JOB_COORDINATION — coordinate multiple jobs
- PLUGIN_JOB_MANUAL_TRIGGER — manually trigger jobs
- PLUGIN_TOOL_DISPATCH — dispatch tool calls to plugins
- PLUGIN_TOOL_REGISTRY — register plugin tools
- PLUGIN_WORKER_POOL_MANAGEMENT — manage worker pool
- PLUGIN_WORKER_AVAILABILITY_CHECK — check worker availability
- PLUGIN_SANDBOX_RUNTIME_ISOLATION — sandbox isolation
- PLUGIN_WEBHOOK_ENDPOINT_VALIDATION — validate webhook endpoints from manifest
- PLUGIN_WEBHOOK_DELIVERY_TRACKING — track webhook deliveries
- PLUGIN_WEBHOOK_SIGNATURE_VERIFICATION — verify webhook signatures
- PLUGIN_WEBHOOK_RAW_BODY_PRESERVATION — preserve raw body for verification
- PLUGIN_NPM_PACKAGE_NAME_SECURITY — block special chars in package names

## Tests to Write

1. **Tool registration** — install plugin with tools, verify tools appear in registry
2. **Tool dispatch** — dispatch tool call to plugin, verify response
3. **Job scheduling** — schedule a plugin job, verify it runs
4. **Job status tracking** — track job through status transitions
5. **Job log capture** — verify job logs are captured and retrievable
6. **Manual job trigger** — manually trigger job, verify execution
7. **Webhook delivery** — send webhook to plugin endpoint, verify delivery tracked
8. **Webhook signature verification** — verify HMAC signature validation
9. **NPM name security** — attempt to install package with special chars, verify rejection

## Verification

All tests pass in `npx vitest run --config apps/server/vitest.e2e.config.ts apps/server/e2e/plugin-execution.test.ts`.
