# 057 - E2E Playwright: Adapter Management UI

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 008, 028, 036
References:

- `.smithers/specs/features.md` — ADAPTER_MANAGEMENT group

## Goal

Add Playwright browser tests covering adapter listing, configuration, enable/disable, and model detection UI.

## Gap Analysis

No existing Playwright test covers adapter management. Features missing coverage:

- Adapter listing and discovery UI (ADAPTER_LISTING_AND_DISCOVERY)
- Adapter installation and configuration UI (ADAPTER_INSTALLATION_AND_CONFIGURATION)
- Adapter enable/disable (ADAPTER_ENABLE_DISABLE)
- Adapter config patching (ADAPTER_CONFIG_PATCHING)
- Adapter config schema endpoint display (ADAPTER_CONFIG_SCHEMA_ENDPOINT)
- Adapter model listing (ADAPTER_MODEL_LISTING)
- Adapter reload/refresh (ADAPTER_RELOAD_REFRESH)

## Spec File

`tests/e2e-browser/adapter-management.spec.ts`

## Tests to Write

1. **Adapter list page loads** — navigate to adapters, verify builtin adapters listed
2. **Adapter detail renders** — click an adapter, verify config schema and status
3. **Enable/disable adapter** — toggle adapter state, verify status change via API
4. **Adapter config update** — patch adapter config, verify saved values
5. **Model listing** — verify adapter shows detected models (if applicable)

## Verification

All tests pass in `npx playwright test tests/e2e-browser/adapter-management.spec.ts`.
