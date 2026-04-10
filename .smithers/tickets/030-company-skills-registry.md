# 030 - Company Skills Registry

Status: todo
Owner: unassigned
Type: implementation
Phase: tier-2
Depends on: 014

## Goal

Implement the company skills system: skill CRUD with JSON schema validation, HTTP endpoint configuration, invocation tracking, import from GitHub repos.

## Scope

- Skill CRUD with key/slug generation (owner/repo/slug format)
- Skill JSON schema: define input parameters with Zod validation
- Skill HTTP endpoint: URL + method for remote skill invocation
- Skill source types: local_path, github, url, catalog, skills_sh
- Skill invocation: validate parameters against schema, call endpoint, track invocation count
- Skill versioning: track version updates
- Skill deactivation: mark inactive without deleting
- Skill import from GitHub: parse repo URL, fetch skill definition
- Skill project scanning: scan 9+ directory patterns for skill files
- Agent skill sync: sync desired skills from agent to company registry
- Built-in skills: register paperclip-api-reference, create-agent, create-plugin skills
- API routes:
  - GET/POST /companies/:cid/skills
  - PATCH/DELETE /skills/:id
  - POST /skills/:id/invoke
  - GET /skills/available

## Features Covered

- COMPANY_SKILL_CREATION
- SKILL_DEFINITION_JSON_SCHEMA
- SKILL_HTTP_ENDPOINT_CONFIGURATION
- SKILL_SOURCE_TYPES
- SKILL_HIERARCHICAL_KEY_FORMAT
- SKILL_AGENT_EXECUTION
- SKILL_INVOCATION_TRACKING
- SKILL_VERSIONING_UPDATES
- SKILL_DEACTIVATION
- SKILL_PARAMETER_VALIDATION
- SKILL_IMPORT_FROM_REPO
- SKILL_IMPORT_COLLISION_RESOLUTION
- SKILL_PROJECT_SCANNING
- BUILT_IN_SKILLS (7 features)

## Verification

- Test: create skill with JSON schema, verify stored
- Test: invoke skill with valid params succeeds
- Test: invoke skill with invalid params returns validation error
- Test: deactivate skill, verify inactive
- Test: list available skills returns built-in + company skills
