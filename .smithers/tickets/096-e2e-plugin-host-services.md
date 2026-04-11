# 096 - E2E Vitest: Plugin Host Services

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 014, 024, 038
References:

- `.smithers/specs/features.md` — PLUGIN_HOST_SERVICES group (11 features)

## Goal

Add vitest e2e tests for plugin host RPC communication, event bus, stream bus, log management, and lifecycle cleanup.

## Gap Analysis

Zero plugin host services tests exist.

## Test File

`apps/server/e2e/plugin-host-services.test.ts`

## Features to Cover

- PLUGIN_HOST_RPC_COMMUNICATION — host-to-plugin RPC calls
- PLUGIN_HOST_METHOD_EXPOSURE — expose host methods to plugins
- PLUGIN_HOST_CLIENT_HANDLER_REGISTRATION — register client handlers
- PLUGIN_EVENT_BUS_PUBSUB — publish/subscribe event bus
- PLUGIN_STREAM_BUS — streaming data bus
- PLUGIN_SECRETS_ACCESS_HANDLER — plugin access to secrets
- PLUGIN_LOG_BUFFERING — buffer plugin logs
- PLUGIN_LOG_RETENTION — retain plugin logs with limits
- PLUGIN_RUNTIME_SANDBOX_ENFORCEMENT — enforce sandbox boundaries
- PLUGIN_DEV_WATCHER_HOT_RELOAD — hot reload in dev mode
- PLUGIN_HOST_LIFECYCLE_CLEANUP — cleanup on plugin unload

## Tests to Write

1. **RPC communication** — host calls plugin method, verify response
2. **Method exposure** — plugin calls host method, verify response
3. **Event bus pub/sub** — publish event, verify subscriber receives it
4. **Secrets access** — plugin requests secret, verify resolved value
5. **Log buffering** — plugin emits logs, verify buffered and retrievable
6. **Log retention** — exceed retention limit, verify old logs pruned
7. **Lifecycle cleanup** — unload plugin, verify resources cleaned up

## Verification

All tests pass in `npx vitest run --config apps/server/vitest.e2e.config.ts apps/server/e2e/plugin-host-services.test.ts`.
