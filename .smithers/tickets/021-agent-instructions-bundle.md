# 021 - Agent Instructions Bundle Management

Status: todo
Owner: unassigned
Type: implementation
Phase: tier-1
Depends on: 008

## Goal

Implement agent instruction bundle management — managed and external modes for agent system prompts, instruction files, and skill declarations.

## Scope

- Managed mode: store instruction files under `.paperclip/companies/{cid}/agents/{aid}/instructions/`
- External mode: read instructions from a user-provided absolute path
- Bundle metadata: mode, rootPath, entryFile, resolvedEntryPath, editable flag, warnings
- File operations: list files, get file content, create/update file, delete file
- Entry file resolution: find AGENT.md, CLAUDE.md, or instructions.md as entry point
- Detect legacy prompt templates and warn
- Default instructions: generate starter AGENT.md with company context, role, capabilities
- Instruction file import from external paths
- API routes:
  - GET /agents/:id/instructions-bundle → bundle metadata + file list
  - PATCH /agents/:id/instructions-bundle → update mode/rootPath
  - GET /agents/:id/instructions-bundle/file?path=X → file content
  - PUT /agents/:id/instructions-bundle/file → create/update file
  - DELETE /agents/:id/instructions-bundle/file?path=X → delete file
- Wire instructions into heartbeat workflow context assembly (buildPrompt reads the entry file)

## Features Covered

- AGENT_INSTRUCTIONS_BUNDLE_MANAGEMENT
- AGENT_INSTRUCTIONS_MANAGED_MODE
- AGENT_INSTRUCTIONS_EXTERNAL_MODE
- AGENT_INSTRUCTIONS_LEGACY_MIGRATION
- AGENT_DEFAULT_INSTRUCTIONS_BUNDLING
- AGENT_INSTRUCTION_FILE_IMPORT

## Verification

- Test: create agent, verify default instructions bundle created with AGENT.md
- Test: update instruction file content, verify persisted
- Test: list files shows all instruction files
- Test: switch to external mode, verify rootPath updated
- Test: heartbeat buildPrompt includes instruction file content
