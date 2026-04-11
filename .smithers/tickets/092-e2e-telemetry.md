# 092 - E2E Vitest: Telemetry

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
References:

- `.smithers/specs/features.md` — TELEMETRY group (4 features)

## Goal

Add vitest e2e tests for telemetry event tracking, client initialization, configuration, and consent management.

## Gap Analysis

Zero telemetry tests exist.

## Test File

`apps/server/e2e/telemetry.test.ts`

## Features to Cover

- TELEMETRY_EVENT_TRACKING — events are recorded
- TELEMETRY_CLIENT_INITIALIZATION — client initializes correctly
- TELEMETRY_OPTIONAL_CONFIGURATION — telemetry can be configured on/off
- TELEMETRY_CONSENT_MANAGEMENT — consent state affects tracking behavior

## Tests to Write

1. **Telemetry disabled by default** — verify no events tracked when telemetry is off
2. **Telemetry enable/disable** — toggle telemetry via settings, verify behavior changes
3. **Consent management** — set consent, verify events start/stop being tracked
4. **Event recording** — with telemetry on, perform actions, verify events recorded

## Verification

All tests pass in `npx vitest run --config apps/server/vitest.e2e.config.ts apps/server/e2e/telemetry.test.ts`.
