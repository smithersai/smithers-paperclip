# 043 - UI Workspace Parity and Duplicate UI Cleanup

Status: todo
Owner: ui-workspace
Type: remediation
Phase: review-remediation
Depends on:

- 032
- 035

References:

- `.smithers/reports/2026-04-11-paperclip-smithers-diff-report.md`
- `apps/ui/src`
- `apps/ui/ui/src`
- `paperclip/ui/src`
- `pnpm-workspace.yaml`

## Original Paperclip Source Areas

- `paperclip/ui/src`
- `paperclip/ui/src/components`
- `paperclip/ui/src/pages`
- `paperclip/ui/src/lib`

## Parity Test Sources

- `paperclip/ui/src/**/*.test.tsx`
- `paperclip/tests`
- `tests/e2e-browser`

## Goal

Make the active UI workspace unambiguous and keep it faithful to Paperclip. The review found that `apps/ui/src` is effectively copied from Paperclip while `apps/ui/ui/src` appears to be a large duplicate that is not active in the workspace.

## Scope

- Decide which UI copy is canonical.
- Remove, archive, or activate `apps/ui/ui` so there is no hidden duplicate source tree.
- Keep active UI source diff against `paperclip/ui/src` intentionally small and documented.
- Restore adapter UI registry imports from real adapter packages once package topology is restored.
- Ensure copied UI screens use real API behavior, not placeholders.
- Add a UI diff review process that flags unapproved divergence from `paperclip/ui/src`.
- Verify navigation, forms, board state, run transcript, approvals, routines, plugin views, settings, and workspaces against live data.

## Acceptance Criteria

- `pnpm-workspace.yaml` includes only the intended UI package or explicitly includes both with distinct purposes.
- There is no inactive 70k+ LOC duplicate UI tree without documentation.
- UI diffs from original Paperclip are reviewed and tied to implementation tickets.
- UI route and component behavior remains Paperclip-faithful unless approved otherwise.

## Verification

- Run a `git diff --no-index --stat paperclip/ui/src apps/ui/src` check and review all changes.
- Run UI typecheck/build/test.
- Run Playwright UI flows for onboarding, companies, agents, projects, issues, approvals, routines, settings, and plugins.
