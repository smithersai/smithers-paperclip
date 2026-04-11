# 041 - CLI Parity

Status: todo
Owner: cli-platform
Type: remediation
Phase: review-remediation
Depends on:

- 032
- 033
- 039
- 040

References:

- `.smithers/reports/2026-04-11-paperclip-smithers-diff-report.md`
- `apps/server/src/cli`
- `paperclip/cli/src`
- `paperclip/cli/src/__tests__`

## Original Paperclip Source Areas

- `paperclip/cli/src`
- `paperclip/cli/src/commands`
- `paperclip/cli/src/checks`
- `paperclip/cli/package.json`
- `paperclip/cli/vitest.config.ts`

## Parity Test Sources

- `paperclip/cli/src/__tests__`
- `paperclip/tests`
- `paperclip/tests/release-smoke`

## Goal

Restore the full Paperclip Commander CLI surface. The current small Bun script is not sufficient for a faithful Paperclip reimplementation.

## Scope

- Restore CLI package, bin name, command registration, telemetry, config store, data-dir handling, and HTTP client.
- Restore onboarding, configure, env export/configure, doctor, repair guidance, DB backup, allowed hostname management, auth, company import/export/delete, issue, approval, plugin, feedback, activity, dashboard, routines, heartbeat/run, and worktree commands.
- Restore prompts for database, LLM, logging, secrets, server, and storage.
- Restore board auth, challenge/approval, bootstrap CEO, and agent JWT env handling.
- Restore worktree init, reseed, isolated instance creation, env writing, merge history, and UI branding behavior.
- Ensure CLI commands call public Paperclip APIs or restored packages, not private compatibility stubs.

## Acceptance Criteria

- CLI help lists the same command families as original Paperclip.
- Existing CLI tests pass or are ported with equivalent assertions.
- CLI import/export round trips company data.
- CLI doctor validates server, auth, database, storage, secrets, logs, ports, and LLM adapter setup.
- Worktree commands create isolated instances with correct config and history behavior.

## Verification

- Port and run `paperclip/cli/src/__tests__`.
- Add smoke tests for `paperclip --help`, `paperclip doctor`, `paperclip onboard`, and `paperclip company export/import`.
- Run worktree command tests on a temporary repo.
