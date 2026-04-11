# 074 - E2E Playwright: Plugin Management UI

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 014, 024, 038
References:

- `.smithers/specs/features.md` — PLUGIN_MANAGEMENT group

## Goal

Add Playwright browser tests covering plugin installation, configuration, enable/disable, health, and listing UI.

## Gap Analysis

No existing Playwright test covers plugin management. Features missing coverage:

- Plugin installation NPM and local (PLUGIN_INSTALLATION_NPM_AND_LOCAL)
- Plugin status tracking UI (PLUGIN_STATUS_TRACKING)
- Plugin manifest validation feedback (PLUGIN_MANIFEST_VALIDATION)
- Plugin config CRUD (PLUGIN_CONFIG_CRUD)
- Plugin health diagnostics UI (PLUGIN_HEALTH_DIAGNOSTICS)
- Plugin enable/disable (PLUGIN_ENABLE_DISABLE)
- Plugin UI slot contributions (PLUGIN_UI_SLOT_CONTRIBUTIONS)
- Plugin dashboard data (PLUGIN_DASHBOARD_DATA)
- Plugin company settings (PLUGIN_COMPANY_SETTINGS)

## Spec File

`tests/e2e-browser/plugin-management.spec.ts`

## Tests to Write

1. **Plugin list page loads** — navigate to plugins page, verify empty state or installed list
2. **Install plugin via API, verify in list** — install a test plugin, verify it appears with correct status
3. **Enable/disable plugin** — toggle plugin state from UI, verify status change
4. **Plugin config CRUD** — update plugin configuration, verify saved values
5. **Plugin health diagnostics** — verify health status displays for installed plugin
6. **Plugin UI slot renders** — verify plugin contributes to expected UI slot

## Verification

All tests pass in `npx playwright test tests/e2e-browser/plugin-management.spec.ts`.
