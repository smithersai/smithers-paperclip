# 082 - E2E Playwright: Issue Execution Policy & Relations

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 005, 018
References:

- `.smithers/specs/features.md` — ISSUE_MANAGEMENT group (execution policy and relations sub-features)

## Goal

Add Playwright browser tests for issue execution policies, issue relations (blocks/blocked-by), sub-tasks, and advanced issue workflow features not covered by existing tests.

## Gap Analysis

Existing `issue-workflows.spec.ts` covers basic status changes and filtering. Missing coverage:

- Issue execution policy multi-stage (ISSUE_EXECUTION_POLICY_MULTI_STAGE)
- Issue execution decisions and transitions (ISSUE_EXECUTION_DECISIONS_AND_TRANSITIONS)
- Issue relations blocks (ISSUE_RELATIONS_BLOCKS)
- Issue sub-tasks (ISSUE_SUB_TASKS)
- Issue checkout with assignee wakeup (ISSUE_CHECKOUT_WITH_ASSIGNEE_WAKEUP)
- Issue release (ISSUE_RELEASE)
- Issue comment reopen (ISSUE_COMMENT_REOPEN)
- Issue board interrupt (ISSUE_BOARD_INTERRUPT)
- Issue read/unread tracking (ISSUE_READ_UNREAD_TRACKING)
- Issue inbox archive/unarchive (ISSUE_INBOX_ARCHIVE_UNARCHIVE)
- Issue approval linking (ISSUE_APPROVAL_LINKING)

## Spec File

`tests/e2e-browser/issue-execution-relations.spec.ts`

## Tests to Write

1. **Issue sub-tasks** — create parent issue, add sub-task, verify hierarchy displays
2. **Issue relations (blocks)** — create two issues, add blocks relation via API, verify relation badge in UI
3. **Issue comment reopen** — close issue, add comment, verify issue reopens
4. **Issue read/unread tracking** — visit issue, verify read state, create new issue verify unread
5. **Issue inbox archive** — archive issue from inbox, verify it moves to archived
6. **Issue execution policy display** — create issue with execution policy via API, verify stages render
7. **Issue approval linking** — link approval to issue, verify approval badge on issue

## Verification

All tests pass in `npx playwright test tests/e2e-browser/issue-execution-relations.spec.ts`.
