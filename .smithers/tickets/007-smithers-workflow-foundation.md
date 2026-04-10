# 007 - Smithers Workflow Foundation

Status: todo
Owner: unassigned
Type: implementation
Phase: 6
Depends on:

- `003-thin-domain-services-invariants.md`
- `005-compatibility-api-core-crud.md`
- `006-copy-paperclip-ui-live-data.md`

References:

- `.smithers/specs/plan.md` section 9
- `.smithers/specs/design.md` sections 8-11
- `.smithers/specs/smithers.md`

## Goal

Register Smithers workflows and run a fake heartbeat end to end through Gateway, projections, and the copied UI.

## Scope

- Add shared Smithers registry and workflow schemas.
- Add workflow run service wrapper.
- Add Gateway workflow registration.
- Add compatibility translator from Smithers events/progress to copied UI live event shapes.
- Add run finalizer utilities.
- Add idempotency helpers for workflow tasks.
- Add fake/test Smithers agent.
- Implement `agent.heartbeat` with fake Smithers agent.
- Implement `agent.wakeup-drain`.
- Add heartbeat run summary projections.
- Add run transcript compatibility API.
- Add active run compatibility API.
- Add run cancellation compatibility API.

## Out of Scope

- Real Claude/Codex/Gemini execution.
- Full heartbeat context.
- Costs/approvals/routines.

## Implementation Notes

- Use stable Smithers task IDs derived from immutable domain IDs.
- Use Smithers durability instead of Paperclip run persistence/resume code.
- Finished Smithers tasks must not duplicate side effects on resume.
- Product run rows are UI-facing projections, not the workflow source of truth.
- Use finalizers so projected run status does not remain running after errors.

## Acceptance Criteria

- Manual wakeup starts a Smithers run.
- Fake Smithers agent produces output.
- Run projection moves queued to running to succeeded.
- Run events appear in API and UI.
- Re-running/resuming does not duplicate finished tasks.
- Cancellation updates Smithers run state and UI projections.

## Verification

- Workflow render-frame tests.
- Workflow run test with fake Smithers agent.
- Resume-after-crash test.
- Run cancellation test.
- UI run transcript smoke test.
