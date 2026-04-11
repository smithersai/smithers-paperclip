# 055 - E2E Playwright: Instance Settings

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 005
References:

- `.smithers/specs/features.md` — INSTANCE_SETTINGS group

## Goal

Add Playwright browser tests covering the instance settings page: CRUD operations, feature flags, deployment configuration, and settings validation.

## Gap Analysis

No existing Playwright test covers the instance settings UI. Features missing coverage:

- Instance settings CRUD (INSTANCE_SETTINGS_CRUD)
- Feedback data sharing defaults (FEEDBACK_DATA_SHARING_DEFAULTS)
- Feature flag management UI (FEATURE_FLAG_MANAGEMENT)
- Secrets management provider selection (SECRETS_MANAGEMENT_PROVIDER_SELECTION)
- Server binding / deployment mode configuration UI (SERVER_BINDING_CONFIGURATION, DEPLOYMENT_MODE_CONFIGURATION)
- Keyboard shortcuts setting (INSTANCE_KEYBOARD_SHORTCUTS_SETTING)
- Username log censoring setting (INSTANCE_USERNAME_LOG_CENSORING_SETTING)
- Experimental isolated workspaces flag (INSTANCE_EXPERIMENTAL_ISOLATED_WORKSPACES_FLAG)
- Scheduler heartbeat overview (INSTANCE_SCHEDULER_HEARTBEAT_OVERVIEW)

## Spec File

`tests/e2e-browser/instance-settings.spec.ts`

## Tests to Write

1. **Settings page loads** — navigate to settings, verify sections render
2. **Toggle feature flag** — enable/disable a feature flag, verify persistence via API
3. **Update feedback sharing defaults** — toggle sharing, verify saved
4. **Keyboard shortcuts setting** — toggle setting on/off
5. **Deployment mode display** — verify current deployment mode is shown
6. **Scheduler heartbeat overview** — verify heartbeat status section renders

## Verification

All tests pass in `npx playwright test tests/e2e-browser/instance-settings.spec.ts`.
