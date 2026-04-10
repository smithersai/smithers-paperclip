# 022 - Company Import/Export Portability

Status: todo
Owner: unassigned
Type: implementation
Phase: tier-1
Depends on: 015

## Goal

Implement company export and import as markdown-first portable packages. Export produces a zip with COMPANY.md, agents/, projects/, tasks/, skills/. Import supports preview, collision strategies, and selective apply.

## Scope

### Export
- Implement `company.export` Smithers workflow
- Snapshot: company, agents, goals, projects, project workspaces, issues, routines, skills
- Generate COMPANY.md with company metadata
- Generate agent files under agents/{urlKey}/AGENT.md
- Generate project files under projects/{urlKey}/PROJECT.md
- Generate task files under tasks/{identifier}.md
- Generate .paperclip.yaml fidelity map with IDs and relationships
- Redact secrets and local-only paths
- Strip environment-specific settings
- Optionally include projects, starter tasks, skills
- API: POST /companies/:cid/export → zip download

### Import Preview
- Implement `company.import-preview` Smithers workflow
- Parse uploaded package (zip or directory)
- Validate COMPANY.md and .paperclip.yaml
- Count entities per type
- Report warnings (unpinned GitHub refs, missing secrets)
- Report collision conflicts with existing entities
- API: POST /companies/import/preview → preview result

### Import Apply
- Implement `company.import-apply` Smithers workflow
- Create new company or merge into existing
- Collision strategies: rename, skip, replace
- Remap IDs between package and database
- Recreate project workspaces where possible
- Import recurring tasks as routines
- Disable imported timer heartbeats by default
- Log import summary
- API: POST /companies/import → import result

## Features Covered

- COMPANY_DATA_EXPORT
- COMPANY_DATA_EXPORT_SELECTIVE_INCLUDE
- COMPANY_DATA_IMPORT
- COMPANY_DATA_IMPORT_AGENT_SAFE_MODE
- COMPANY_IMPORT_PREVIEW
- COMPANY_IMPORT_COLLISION_STRATEGIES
- COMPANY_IMPORT_ROUTINE_PRESERVATION
- COMPANY_IMPORT_WORKSPACE_GIT_METADATA
- COMPANY_IMPORT_FROM_GITHUB

## Verification

- Test: export company with agents/projects/issues, verify zip contains COMPANY.md
- Test: export redacts secrets
- Test: import preview reports entity counts and warnings
- Test: import creates new company with correct data
- Test: import with collision "skip" skips existing entities
- Test: round-trip export→import preserves data
