# 087 - E2E Playwright: Documents & Work Products Deep Coverage

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 012
References:

- `.smithers/specs/features.md` — DOCUMENTS_AND_WORK_PRODUCTS group

## Goal

Add Playwright browser tests for document revision history, optimistic locking conflict detection, diff comparison, work product CRUD, and delivery confirmation beyond what `issue-documents.spec.ts` covers.

## Gap Analysis

Existing `issue-documents.spec.ts` only covers creating a document and listing multiple comments. Missing coverage:

- Document revision history display (DOCUMENT_REVISION_HISTORY)
- Document revision change summary (DOCUMENT_REVISION_CHANGE_SUMMARY)
- Document optimistic locking conflict UI (DOCUMENT_OPTIMISTIC_LOCKING)
- Document diff comparison (DOCUMENT_DIFF_COMPARISON)
- Rich markdown editing (RICH_MARKDOWN_EDITING)
- Document key-based lookup (DOCUMENT_KEY_BASED_LOOKUP)
- Work product creation and tracking (WORK_PRODUCT_CREATION_FROM_RUNS, WORK_PRODUCT_UPDATE_AND_TRACKING)
- Work product types display (ISSUE_WORK_PRODUCT_TYPES)
- Work product review states (ISSUE_WORK_PRODUCT_REVIEW_STATES)
- Work product primary designation (ISSUE_WORK_PRODUCT_PRIMARY_DESIGNATION)

## Spec File

`tests/e2e-browser/documents-workproducts.spec.ts`

## Tests to Write

1. **Document revision history** — edit document multiple times via API, verify revision list displays
2. **Document diff comparison** — view diff between two revisions, verify diff renders
3. **Document conflict detection** — open document in two contexts, save both, verify conflict UI appears
4. **Rich markdown editing** — edit document with markdown, verify rendered preview
5. **Work product listing** — create work products via API on issue, verify they appear on issue detail
6. **Work product types** — create different work product types, verify type badges display
7. **Work product review state** — change review state, verify badge updates
8. **Work product primary designation** — mark work product as primary, verify primary indicator

## Verification

All tests pass in `npx playwright test tests/e2e-browser/documents-workproducts.spec.ts`.
