# 077 - E2E Playwright: Company Skills Registry UI

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 014, 030
References:

- `.smithers/specs/features.md` — COMPANY_SKILLS group

## Goal

Add Playwright browser tests covering the company skills registry: creation, listing, assignment, deactivation, and file management UI.

## Gap Analysis

No existing Playwright test covers company skills. Features missing coverage:

- Company skill creation UI (COMPANY_SKILL_CREATION)
- Skill definition JSON schema display (SKILL_DEFINITION_JSON_SCHEMA)
- Skill source types UI (SKILL_SOURCE_TYPES)
- Skill hierarchical key format display (SKILL_HIERARCHICAL_KEY_FORMAT)
- Skill versioning and updates UI (SKILL_VERSIONING_UPDATES)
- Skill deactivation (SKILL_DEACTIVATION)
- Skill trust levels display (SKILL_TRUST_LEVELS)
- Skill file listing (SKILL_FILE_LISTING)
- Skill compatibility states (SKILL_COMPATIBILITY_STATES)

## Spec File

`tests/e2e-browser/company-skills.spec.ts`

## Tests to Write

1. **Skills list page loads** — navigate to skills, verify empty state or list
2. **Create skill via API, verify in list** — create a skill, verify it appears with correct key format
3. **Skill detail page** — click skill, verify definition, source type, trust level displayed
4. **Deactivate skill** — deactivate from UI, verify status change
5. **Skill file listing** — verify skill files are listed on detail page
6. **Skill compatibility display** — verify compatibility state badge renders

## Verification

All tests pass in `npx playwright test tests/e2e-browser/company-skills.spec.ts`.
