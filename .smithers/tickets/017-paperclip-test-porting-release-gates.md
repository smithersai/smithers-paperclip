# 017 - Paperclip Test Porting and Release Gates

Status: todo
Owner: unassigned
Type: verification
Phase: cross-cutting
Depends on: all implementation tickets
References:

- `.smithers/specs/plan.md` sections 19-22
- `.smithers/specs/prd.md`
- `.smithers/specs/features.md`

## Goal

Port reusable Paperclip black-box tests and enforce the final release gate for the Smithers-backed clone.

## Scope

- Maintain a test coverage map from `.smithers/specs/features.md` to unit, integration, workflow, UI, E2E, and smoke tests.
- Port direct E2E tests:
  - `paperclip/tests/e2e/onboarding.spec.ts`
  - `paperclip/tests/e2e/signoff-policy.spec.ts`
  - `paperclip/tests/release-smoke/docker-auth-onboarding.spec.ts`
- Port API contract tests that assert externally observable HTTP behavior.
- Rewrite domain behavior tests around clone services or compatibility APIs.
- Reuse UI behavior tests where copied UI behavior remains the same.
- Mark implementation-detail tests as references only unless the clone intentionally preserves the same internals.
- Run and document final release gate.

## Reuse Directly

- Onboarding E2E: local trusted onboarding, company creation, CEO creation, starter issue, first run where available.
- Signoff policy E2E: review/approval happy path, changes requested, required comments, participant authorization, review-only completion.
- Docker auth onboarding smoke: login, onboarding, first CEO assignment wake/run in Docker-style deployment.

## Port as API Contract Tests

- Health.
- Activity routes.
- Company path guards and branding.
- Company portability routes.
- Company skills routes.
- Agent runtime validation, instructions, permissions, skills.
- Approval idempotency.
- CLI auth.
- Instance settings.
- Issue activity, attachments, closed workspace, comment reopen, dependency wakeups, document restore, execution policy, feedback, update-comment wakeups, goal context.
- Project env.
- Routines.
- Assets.
- Inbox dismissals.
- Private hostname guard.
- Board mutation guard.

## Rewrite as Domain/API Behavior Tests

- Budgets service behavior.
- Issues service behavior.
- Issue execution policy behavior.
- Routines service behavior.
- Company portability behavior.
- Company skills behavior.
- Feedback behavior.
- Monthly spend behavior.
- Storage provider behavior.
- Execution workspace behavior.
- Workspace runtime behavior.
- Work product transaction behavior.
- Invite behavior.
- Quota window behavior.

## Reuse as UI Behavior Tests

- Comment thread.
- Issue properties.
- Issues list.
- New issue dialog.
- Issue documents section.
- Run transcript.
- Issue chat thread.
- Markdown body/editor.
- Inbox.
- Activity formatting.
- Assignees.
- Company routes/selection.
- Issue tree.
- Project workspaces tab.
- Routine UI.
- Zip/archive behavior.

## Do Not Use as Release Gates

- Adapter command-construction tests, except for user-visible runtime contract outcomes.
- Dev-runner, HMR, startup banner, logger timezone, and repo-path tests unless intentionally preserved.
- Low-level CSS/component internals.
- Paperclip-specific package names, internal file paths, or exact generated instruction file contents unless intentionally retained.

## Acceptance Criteria

- Every feature group in `.smithers/specs/features.md` has an owner and at least one verification path.
- All acceptance criteria in `.smithers/specs/prd.md` are either passing or explicitly documented as deferred.
- Typecheck passes.
- Unit tests pass.
- Integration tests pass.
- Workflow tests pass.
- UI tests pass.
- E2E tests pass.
- Build passes.
- Docker smoke passes if Docker is in release scope.
- A demo company can be created, run a fake or real agent, create work output, hit a budget, request approval, and export/import.

## Verification

- Generate or maintain a feature-to-test matrix.
- Run full local test suite.
- Run release smoke.
- Record known gaps with ticket links, not loose notes.
