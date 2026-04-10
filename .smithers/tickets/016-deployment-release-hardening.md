# 016 - Deployment, Health, Database, and Release Hardening

Status: todo
Owner: unassigned
Type: implementation
Phase: 15
Depends on:

- `001-foundation-ui-smithers-scaffold.md`
- `015-portability-cli-worktrees-mcp.md`

References:

- `.smithers/specs/plan.md` section 18
- `.smithers/specs/design.md` sections 27-29
- `.smithers/specs/prd.md` sections 27-30

## Goal

Make the product shippable in local and Docker deployment modes with health checks, backup/restore, redaction, exposure controls, and release smoke coverage.

## Scope

- Complete Docker build.
- Complete local persistent instance defaults.
- Complete external database mode if included in first release.
- Complete storage provider configuration.
- Complete secrets provider configuration.
- Complete Smithers schema evolution and auto-apply policy.
- Complete database backup/restore.
- Complete health dependency checks.
- Complete logging configuration and redaction.
- Add rate limiting for auth/key routes.
- Add deployment mode/exposure config.
- Add allowed hostname management.
- Add environment variable export.
- Add release smoke tests.
- Add operational docs.

## Out of Scope

- Full multi-node cloud coordination unless explicitly added to release scope.
- Hosted SaaS billing/tenant isolation.

## Implementation Notes

- Local-first operation is the default.
- Public/private authenticated exposure must enforce trusted-origin and hostname guards.
- Logs, health output, backups, and exported env must redact secrets.
- Schema evolution should follow Smithers-supported patterns, not Paperclip migrations.

## Acceptance Criteria

- Local run works from a clean machine.
- Docker run persists data.
- Authenticated private and public modes work.
- Health endpoint reports dependency status.
- Backup and restore work for a demo instance.
- Operational docs cover install, local run, auth modes, Smithers runtimes, plugins/tools, routines, budgets, import/export, and troubleshooting.
- Release smoke passes.

## Verification

- Docker smoke.
- Authenticated deployment E2E.
- Backup/restore test.
- Smithers schema compatibility test.
- Full test suite.
- Port `paperclip/tests/release-smoke/docker-auth-onboarding.spec.ts`.
