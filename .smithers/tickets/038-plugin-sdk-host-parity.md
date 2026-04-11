# 038 - Plugin SDK and Host Parity

Status: todo
Owner: plugin-platform
Type: remediation
Phase: review-remediation
Depends on:

- 032
- 033
- 035
- 037

References:

- `.smithers/reports/2026-04-11-paperclip-smithers-diff-report.md`
- `apps/server/src/api/compatibility-routes/plugins.ts`
- `paperclip/packages/plugins/sdk`
- `paperclip/packages/plugins/create-paperclip-plugin`
- `paperclip/server/src/__tests__/plugin-*.test.ts`

## Original Paperclip Source Areas

- `paperclip/packages/plugins/sdk`
- `paperclip/packages/plugins/create-paperclip-plugin`
- `paperclip/server/src`
- `paperclip/server/src/routes/plugins.ts`
- `paperclip/server/src/services/plugin-worker-manager.ts`
- `paperclip/server/src/services/plugin-host-services.ts`

## Parity Test Sources

- `paperclip/server/src/__tests__/plugin-worker-manager.test.ts`
- `paperclip/server/src/__tests__/plugin-dev-watcher.test.ts`
- `paperclip/server/src/__tests__/plugin-telemetry-bridge.test.ts`
- `paperclip/server/src/__tests__/plugin-*.test.ts`

## Goal

Restore Paperclip's plugin platform, not just manifest loading plus local tool execution.

## Scope

- Restore plugin SDK package public API, types, examples, and generated scaffold behavior.
- Restore plugin manifest validation, install, upgrade, downgrade, enable, disable, uninstall, and health lifecycle.
- Restore worker process manager and JSON-RPC host protocol.
- Restore plugin event bus, job scheduler, stream/log handling, telemetry bridge, and dev watcher behavior.
- Restore plugin host services for Paperclip entities, state, secrets, tools, webhooks, jobs, and UI contributions.
- Restore plugin capability enforcement and signature verification.
- Integrate Smithers `defineTool()` only as an adapter for plugin tools, not as the whole plugin platform.
- Capture plugin stdout/stderr/logs without allowing plugin failures to crash the server.

## Acceptance Criteria

- Existing Paperclip plugin SDK consumers can compile against the restored SDK.
- `create-paperclip-plugin` scaffolds a plugin that installs and runs locally.
- Plugin worker manager tests pass.
- Plugin tool dispatch, jobs, webhooks, state, capabilities, logs, and telemetry match original Paperclip behavior.
- Plugin UI slot declarations are served to the copied UI with real data.

## Verification

- Port and run `paperclip/server/src/__tests__/plugin-worker-manager.test.ts`.
- Port and run `paperclip/server/src/__tests__/plugin-dev-watcher.test.ts`.
- Port and run `paperclip/server/src/__tests__/plugin-telemetry-bridge.test.ts`.
- Add an end-to-end local plugin fixture that installs, exposes a tool, runs a job, receives a webhook, and writes state.
