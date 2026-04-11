# 076 - E2E Playwright: Feedback System UI

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 013, 029
References:

- `.smithers/specs/features.md` — FEEDBACK_SYSTEM group
- `.smithers/specs/features.md` — COMPANY_FEEDBACK_SHARING_PREFERENCES, COMPANY_FEEDBACK_SHARING_CONSENT_AUDIT, COMPANY_FEEDBACK_TRACE_LISTING

## Goal

Add Playwright browser tests covering feedback trace capture, voting UI, sharing preferences, and feedback listing.

## Gap Analysis

No existing Playwright test covers the feedback system. Features missing coverage:

- Feedback trace capture UI (FEEDBACK_TRACE_CAPTURE)
- Feedback vote collection UI (FEEDBACK_VOTE_COLLECTION)
- Feedback sharing preferences UI (FEEDBACK_SHARING_PREFERENCES)
- Feedback metadata collection (FEEDBACK_METADATA_COLLECTION)
- Company feedback sharing consent UI (COMPANY_FEEDBACK_SHARING_CONSENT_AUDIT)
- Company feedback trace listing UI (COMPANY_FEEDBACK_TRACE_LISTING)

## Spec File

`tests/e2e-browser/feedback-system.spec.ts`

## Tests to Write

1. **Feedback page loads** — navigate to feedback section, verify renders
2. **Submit feedback vote** — create a feedback trace via API, submit a vote from UI
3. **Feedback sharing preferences** — toggle sharing preferences, verify saved
4. **Feedback consent audit** — verify consent modal/flow works for sharing
5. **Feedback trace listing** — create traces via API, verify they appear in list

## Verification

All tests pass in `npx playwright test tests/e2e-browser/feedback-system.spec.ts`.
