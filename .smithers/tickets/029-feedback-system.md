# 029 - Feedback System

Status: todo
Owner: unassigned
Type: implementation
Phase: tier-2
Depends on: 013

## Goal

Implement the feedback collection, redaction, and export system for run quality tracking.

## Scope

- Feedback votes: up/down votes on issue comments with optional reason
- Feedback traces: capture run context (input, output, tool calls) for quality analysis
- Feedback redaction: sanitize traces before export (remove secrets, PII patterns)
- Feedback bundles: aggregate traces into export-ready bundles
- Feedback export workflow: build redacted envelope and optionally send to remote endpoint
- Company feedback sharing preferences: consent tracking with timestamp and terms version
- Document revision feedback: track feedback on specific document versions
- API routes:
  - GET/POST /issues/:id/feedback-votes
  - GET /issues/:id/feedback-traces
  - GET /companies/:cid/feedback/traces
  - POST /companies/:cid/feedback/export

## Features Covered

- FEEDBACK_TRACE_CAPTURE
- FEEDBACK_VOTE_COLLECTION
- FEEDBACK_REDACTION_AND_SANITIZATION
- FEEDBACK_EXPORT_TO_REMOTE
- FEEDBACK_CONTEXT_EXTRACTION
- FEEDBACK_METADATA_COLLECTION
- FEEDBACK_SHARING_PREFERENCES
- FEEDBACK_DATA_ENVELOPE_VERSIONING
- FEEDBACK_BUNDLE_CREATION

## Verification

- Test: create vote on issue comment, verify stored
- Test: create feedback trace with run data
- Test: export traces produces redacted bundle
- Test: traces with secret-like values are redacted
