# 015 - Company Portability, CLI, Worktrees, and MCP

Status: todo
Owner: unassigned
Type: implementation
Phase: 14
Depends on:

- `011-routines-gateway-cron.md`
- `012-workspaces-work-products.md`
- `014-plugins-tools-sandbox-skills.md`

References:

- `.smithers/specs/plan.md` section 17
- `.smithers/specs/design.md` sections 21 and 26
- `.smithers/specs/prd.md` sections 26-28

## Goal

Finish operational workflows and external interfaces: company export/import, CLI onboarding/ops, worktree instances, and Smithers-backed MCP tools.

## Scope

- Implement company export workflow.
- Implement company import preview workflow.
- Implement company import apply workflow.
- Implement markdown package parser/writer.
- Implement `.paperclip.yaml` fidelity map.
- Implement collision strategies.
- Implement secret/path redaction.
- Implement import of recurring tasks as routines.
- Implement CLI onboard wizard.
- Implement CLI doctor/repair.
- Implement CLI env export/configure.
- Implement CLI database backup command.
- Implement CLI allowed hostname management.
- Implement CLI heartbeat/run routine commands.
- Implement worktree init/reseed/env.
- Implement worktree isolated instance creation and seed modes.
- Implement worktree UI branding.
- Register product MCP tools through Smithers MCP support.

## Out of Scope

- Porting Paperclip's MCP server package.
- Enterprise import/export formats beyond PRD package behavior.

## Implementation Notes

- Export packages must be markdown-first and rooted at `COMPANY.md`.
- Imported scheduled heartbeats must be disabled by default.
- Secrets and local paths must be redacted.
- Import preview should be deterministic and safe to inspect.
- MCP tools use the same auth, company scoping, and domain services as UI/API.
- Long-running MCP operations map to Smithers workflow runs.

## Acceptance Criteria

- Export/import round trip preserves selected company state without secrets.
- Import preview reports create/update/skip/collision warnings.
- CLI can bootstrap and run a local instance.
- CLI can doctor, configure env, manage allowed hostnames, backup, and trigger safe runs.
- Worktree instance is isolated from default instance.
- MCP can list companies/issues and start safe long-running operations.
- No Paperclip MCP server package is ported.

## Verification

- Import/export golden package tests.
- Port portability route/service behavior tests as API/workflow tests.
- CLI smoke tests.
- Worktree isolation tests.
- MCP tool tests.
