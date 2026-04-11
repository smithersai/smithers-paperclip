# 099 - E2E Vitest: Heartbeat Runtime Advanced

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 009
References:

- `.smithers/specs/features.md` — HEARTBEAT_AGENT_RUNTIME group (advanced features)

## Goal

Add vitest e2e tests for heartbeat runtime features not covered by existing tests: event streaming, run cancellation, summary generation, live runs listing, and session management.

## Gap Analysis

The full-flow.test.ts touches heartbeat runs but does not test streaming, cancellation, summaries, or session compaction. These are user-facing behaviors visible in the UI and API.

## Test File

`apps/server/e2e/heartbeat-runtime-advanced.test.ts`

## Features to Cover

- RUN_EVENT_STREAMING — stream run events to clients
- RUN_CANCELLATION — cancel an in-progress run
- RUN_SUMMARY_GENERATION — generate run summary after completion
- RUN_WORKSPACE_OPERATIONS_VIEW — view workspace operations for a run
- LIVE_RUNS_LISTING — list currently running heartbeat runs
- TASK_SESSION_MANAGEMENT — manage task sessions
- SESSION_COMPACTION_POLICY — compact old sessions
- RUN_WAKEUP_REQUESTS — request agent wakeup

## Tests to Write

1. **Run cancellation** — start a run, cancel it, verify status is cancelled
2. **Run summary** — complete a run, verify summary is generated
3. **Live runs listing** — with active runs, verify listing returns them
4. **Run event streaming** — verify events stream during run execution
5. **Workspace operations view** — verify workspace ops recorded for run
6. **Wakeup request** — submit wakeup request, verify it triggers run

## Verification

All tests pass in `npx vitest run --config apps/server/vitest.e2e.config.ts apps/server/e2e/heartbeat-runtime-advanced.test.ts`.
