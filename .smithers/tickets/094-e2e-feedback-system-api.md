# 094 - E2E Vitest: Feedback System API

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 013, 029
References:

- `.smithers/specs/features.md` — FEEDBACK_SYSTEM group (9 features)

## Goal

Add vitest e2e tests for the feedback system API: trace capture, voting, redaction, export, and bundle creation.

## Gap Analysis

Zero feedback system API tests exist. The Playwright ticket (076) covers UI, but the API surface needs independent testing.

## Test File

`apps/server/e2e/feedback-system.test.ts`

## Features to Cover

- FEEDBACK_TRACE_CAPTURE — capture feedback traces from agent runs
- FEEDBACK_VOTE_COLLECTION — collect votes (thumbs up/down, ratings)
- FEEDBACK_REDACTION_AND_SANITIZATION — redact sensitive data from traces
- FEEDBACK_EXPORT_TO_REMOTE — export feedback data
- FEEDBACK_CONTEXT_EXTRACTION — extract context from feedback
- FEEDBACK_METADATA_COLLECTION — collect metadata with feedback
- FEEDBACK_SHARING_PREFERENCES — per-company sharing configuration
- FEEDBACK_DATA_ENVELOPE_VERSIONING — versioned data envelope
- FEEDBACK_BUNDLE_CREATION — create feedback bundles for export

## Tests to Write

1. **Create feedback trace** — submit trace, verify stored
2. **Vote collection** — submit vote on trace, verify recorded
3. **Redaction** — submit trace with sensitive data, verify redacted on retrieval
4. **Metadata collection** — submit trace with metadata, verify metadata stored
5. **Sharing preferences** — set sharing preferences, verify they affect export behavior
6. **Bundle creation** — create feedback bundle, verify it contains expected traces
7. **Company feedback listing** — list traces for company, verify scoping

## Verification

All tests pass in `npx vitest run --config apps/server/vitest.e2e.config.ts apps/server/e2e/feedback-system.test.ts`.
