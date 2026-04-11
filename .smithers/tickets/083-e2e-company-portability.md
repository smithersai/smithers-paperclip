# 083 - E2E Playwright: Company Portability (Import/Export)

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 015, 022
References:

- `.smithers/specs/features.md` — COMPANY_AND_ORGANIZATION group (portability sub-features)

## Goal

Add Playwright browser tests for company data export and import flows through the UI.

## Gap Analysis

Existing `company-management.spec.ts` covers basic CRUD. Missing coverage:

- Company data export (COMPANY_DATA_EXPORT)
- Company data export selective include (COMPANY_DATA_EXPORT_SELECTIVE_INCLUDE)
- Company data import (COMPANY_DATA_IMPORT)
- Company import preview (COMPANY_IMPORT_PREVIEW)
- Company import collision strategies (COMPANY_IMPORT_COLLISION_STRATEGIES)
- Company archival and deletion (COMPANY_ARCHIVAL_AND_DELETION)
- Company cascading delete (COMPANY_CASCADING_DELETE)

## Spec File

`tests/e2e-browser/company-portability.spec.ts`

## Tests to Write

1. **Company export** — trigger export from UI, verify download/response contains expected data
2. **Company export selective** — export with selective includes, verify only selected entities present
3. **Company import preview** — upload an export file, verify preview shows entities to import
4. **Company import with collision strategy** — import with rename strategy, verify renamed entities
5. **Company archival** — archive a company from settings, verify status change
6. **Company deletion with cascade** — delete company, verify all child entities removed

## Verification

All tests pass in `npx playwright test tests/e2e-browser/company-portability.spec.ts`.
