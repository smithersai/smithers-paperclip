# 008 - Smithers Agents and Runtime Mapping

Status: todo
Owner: unassigned
Type: implementation
Phase: 7
Depends on: `007-smithers-workflow-foundation.md`
References:

- `.smithers/specs/plan.md` section 10
- `.smithers/specs/design.md` sections 12-13
- `.smithers/specs/prd.md` section 10

## Goal

Execute real agents through Smithers built-in agents and a thin Paperclip-compatible runtime settings mapper.

## Scope

- Implement Smithers agent factory.
- Map Paperclip runtime enum values and copied UI config fields to Smithers agent configuration.
- Wire Smithers built-ins available in the installed version, including ClaudeCodeAgent, CodexAgent, GeminiAgent, and other supported runtimes.
- Add thin process/http compatibility wrappers only if needed for tests or development fixtures.
- Implement runtime model listing/detection through Smithers capabilities.
- Implement runtime diagnostics.
- Implement runtime config schemas and UI field compatibility.
- Implement session state persistence/projection.
- Implement task sessions and session reset.
- Implement instruction bundle loading/editing.
- Implement default agent instructions.
- Implement skill list/sync preferences where Smithers runtimes expose the needed metadata.
- Map Smithers usage/quota events into quota-window projections where supported.

## Out of Scope

- Porting `packages/adapters/`.
- Porting `packages/adapter-utils/`.
- Porting `server/adapters/`.
- Building a new general adapter framework.

## Implementation Notes

- Runtime compatibility is a mapper, not a Paperclip adapter architecture.
- Keep Paperclip runtime enum values in DTOs when it reduces copied UI/test churn.
- Smithers owns command invocation, streaming, cancellation, usage extraction, session handling, retry semantics, and diagnostics where supported.
- Only unsupported runtimes get thin Smithers-compatible wrappers.

## Acceptance Criteria

- At least one local LLM CLI runtime can run if installed.
- Session state updates after a run.
- Runtime environment failures are clear and non-fatal to Gateway.
- Runtime diagnostics are visible through API/UI.
- No Paperclip adapter package or adapter-utils layer is ported.

## Verification

- Runtime mapping unit tests.
- Smithers agent integration tests with fake binaries/endpoints where needed.
- Manual smoke with a real local CLI where available.
- Port reusable runtime contract outcomes from adapter tests without preserving implementation-specific command construction.
