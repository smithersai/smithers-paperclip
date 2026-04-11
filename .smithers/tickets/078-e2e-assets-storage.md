# 078 - E2E Playwright: Assets & Storage UI

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 005, 042
References:

- `.smithers/specs/features.md` — ASSETS_AND_STORAGE group

## Goal

Add Playwright browser tests covering asset upload, serving, logo management, and attachment handling through the UI.

## Gap Analysis

No existing Playwright test covers asset upload or storage. Features missing coverage:

- Asset upload and storage (ASSET_UPLOAD_AND_STORAGE)
- Asset serving (ASSET_SERVING)
- Asset hash deduplication (ASSET_HASH_DEDUPLICATION)
- Attachment type validation (ATTACHMENT_TYPE_VALIDATION)
- Inline attachment handling (INLINE_ATTACHMENT_HANDLING)
- Company logo storage/management (COMPANY_LOGO_STORAGE, COMPANY_LOGO_MANAGEMENT)

## Spec File

`tests/e2e-browser/assets-storage.spec.ts`

## Tests to Write

1. **Upload company logo** — upload an image as company logo, verify it displays
2. **Asset serving** — upload asset via API, verify it serves at the expected URL
3. **Issue attachment upload** — attach a file to an issue from UI, verify it appears
4. **Attachment type validation** — attempt to upload invalid type, verify rejection
5. **Logo change** — replace company logo, verify new logo displays

## Verification

All tests pass in `npx playwright test tests/e2e-browser/assets-storage.spec.ts`.
