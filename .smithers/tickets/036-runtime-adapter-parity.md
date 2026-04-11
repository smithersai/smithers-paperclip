# 036 - Runtime Adapter Parity

Status: todo
Owner: adapter-parity
Type: remediation
Phase: review-remediation
Depends on:

- 032
- 033
- 035

References:

- `.smithers/reports/2026-04-11-paperclip-smithers-diff-report.md`
- `apps/server/src/workflows/paperclip-unified.workflow.tsx`
- `apps/server/src/api/compatibility-routes/agents.ts`
- `paperclip/packages/adapter-utils/src`
- `paperclip/packages/adapters`
- `paperclip/server/src/__tests__/*adapter*.test.ts`

## Original Paperclip Source Areas

- `paperclip/packages/adapters`
- `paperclip/packages/adapter-utils/src`
- `paperclip/server/src`
- `paperclip/packages/shared/src`

## Parity Test Sources

- `paperclip/server/src/__tests__/*adapter*.test.ts`
- `paperclip/packages/adapter-utils/src/billing.test.ts`
- `paperclip/packages/adapter-utils/src/server-utils.test.ts`
- `paperclip/packages/adapters`

## Goal

Restore full Paperclip adapter behavior for every supported UI/runtime type. Generic fallback execution is not acceptable for adapters that original Paperclip supported.

## Scope

- Restore adapter registry behavior, model listing, config schemas, environment checks, and enable/disable state.
- Implement runtime-specific execution for `process`, `http`, `claude_local`, `codex_local`, `gemini_local`, `opencode_local`, `pi_local`, `cursor`, `openclaw_gateway`, and Hermes if still present in current UI/shared types.
- Restore command construction, working directory handling, environment injection, stdout/stderr parsing, structured transcript events, tool-call parsing, and status transitions.
- Restore session resume, session compaction, task session tracking, and cancellation semantics.
- Restore skill sync and skill injection behavior per adapter.
- Restore billing and usage extraction using adapter-utils.
- Restore runtime diagnostics and environment setup guidance.
- Preserve Smithers agent wrappers only where they expose the same Paperclip adapter contract.

## Acceptance Criteria

- The adapter registry lists the same supported adapter types as Paperclip shared types and UI.
- Each adapter has parity tests for environment detection, config validation, execution, session behavior, skill sync, and billing extraction where original Paperclip had them.
- Unsupported local tools fail with actionable environment diagnostics, not generic fallback behavior.
- Agent creation and update reject unsupported adapter configs.
- Heartbeat/workflow execution records Paperclip-compatible run logs, costs, sessions, and activity events.

## Verification

- Port and run original adapter tests from `paperclip/server/src/__tests__` and `paperclip/packages/adapters`.
- Port `paperclip/packages/adapter-utils/src/*test.ts`.
- Run a fake/process adapter smoke and at least one local CLI adapter smoke in CI-capable form.
