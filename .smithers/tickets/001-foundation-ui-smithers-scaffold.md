# 001 - Foundation, Copied UI, and Smithers Scaffold

Status: todo
Owner: unassigned
Type: implementation
Phase: 0
Depends on: none
References:

- `.smithers/specs/plan.md` section 3
- `.smithers/specs/design.md` sections 1-5
- `.smithers/specs/prd.md` section 1.1

## Goal

Create a runnable application skeleton that hosts the copied Paperclip UI, Smithers Gateway, product schema registration, local instance storage, and minimal compatibility route stubs.

## Scope

- Create the application package structure.
- Copy `paperclip/ui` as the initial UI package.
- Keep the Paperclip UI test setup where practical.
- Add TypeScript, Bun, React/Vite, test runner, linter/formatter, and build scripts around the copied UI.
- Add Smithers dependency and base config.
- Add `createSmithers()` bootstrap with an initially small schema registry.
- Use a single local persistent SQLite database managed by Smithers for the first deployment mode.
- Add local instance directory resolution.
- Add config loading for deployment mode, exposure, storage, secrets, host/port, and telemetry.
- Add Smithers Gateway startup/shutdown lifecycle.
- Add a static health endpoint.
- Add minimal compatibility route stubs required for the copied UI to boot.

## Out of Scope

- Full domain schema.
- Authenticated deployment.
- Real agent execution.
- Full API implementation.
- UI redesign.

## Implementation Notes

- Do not create a standalone Express app as the long-term API architecture. Use Smithers Gateway/startServer route support.
- Do not rebuild Paperclip's server bootstrap. Preserve only compatibility behavior required by the copied UI.
- Keep the app runnable before any real data model exists.
- Add a clear local instance path convention so later tickets do not invent another one.

## Acceptance Criteria

- `dev` starts the UI, Smithers Gateway, and database bootstrap.
- `health` returns ok.
- The copied Paperclip UI loads against compatibility stubs.
- Smithers initializes internal tables and the initial product schema on an empty instance.
- Test, typecheck, and build scripts exist.
- The app can be started from a clean checkout with documented environment defaults.

## Verification

- Unit test config parsing.
- Unit test instance path resolution.
- Integration test Smithers bootstrap/table creation.
- Smoke test API/UI startup.
- Manual browser check that the copied UI shell renders.
