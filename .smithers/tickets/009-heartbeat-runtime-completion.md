# 009 - Heartbeat Runtime Completion

Status: todo
Owner: unassigned
Type: implementation
Phase: 8
Depends on:

- `007-smithers-workflow-foundation.md`
- `008-smithers-agent-runtime-mapping.md`

References:

- `.smithers/specs/plan.md` section 11
- `.smithers/specs/design.md` sections 10-14
- `.smithers/specs/prd.md` sections 18-20

## Goal

Match Paperclip's user-visible execution loop using Smithers workflows, built-in runtime support, projections, and domain services.

## Scope

- Complete heartbeat preflight:
  - agent status.
  - budget invocation block.
  - wake policy.
  - per-agent concurrency.
  - issue/project context.
- Implement issue-specific execution locks.
- Implement agent-driven issue checkout API usable from runtime tools.
- Assemble context: company, goal, project, issue, ancestors, comments, workspaces, budget, tools.
- Resolve secret/runtime environment only at runtime.
- Implement log storage and excerpts.
- Implement Smithers usage/progress/result projection persistence.
- Implement run summary comment generation.
- Implement work product creation from run results.
- Implement agent status transitions during runs.
- Implement cancellation and orphan recovery.
- Implement Smithers retry/cancellation policy for supported runtimes.
- Complete run transcript UI and live run widget.

## Out of Scope

- Full approval/budget policy flows.
- Advanced workspaces.
- Plugins.

## Implementation Notes

- Do not port Paperclip's heartbeat poller.
- Heartbeat is a Smithers workflow composed from preflight, checkout, workspace, context, execute, and postprocess steps.
- External runtime invocation should not be retried unless idempotent or represented as a new linked run.
- Checkout remains a domain transaction.
- Run, activity, and transcript rows are compatibility projections from Smithers lifecycle/progress events and domain mutations.

## Acceptance Criteria

- Assignment wakeup causes an agent to run.
- Agent can checkout, comment, update issue, and finish.
- Logs stream live.
- Failures are visible in run transcript, activity, and agent state.
- Cancellation updates run and agent state.
- Stale locks do not permanently block issues.
- Milestone 1 demo can run end to end.

## Verification

- End-to-end fake Smithers agent issue execution.
- Concurrent checkout and run lock tests.
- Cancellation tests.
- Orphan recovery tests.
- UI transcript tests.
- Port `paperclip/tests/e2e/onboarding.spec.ts` through first wake/run where possible.
