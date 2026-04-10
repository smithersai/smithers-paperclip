# 002 - Product Schemas and Compatibility DTOs

Status: todo
Owner: unassigned
Type: implementation
Phase: 1
Depends on: `001-foundation-ui-smithers-scaffold.md`
References:

- `.smithers/specs/plan.md` section 4
- `.smithers/specs/design.md` sections 6 and 31
- `.smithers/specs/features.md`

## Goal

Define the product data model with Zod schemas registered through `createSmithers()`, and define Paperclip-compatible DTO serializers for the copied UI.

## Scope

- Define instance schemas: settings, user/session abstraction, roles, board API keys, CLI auth challenges.
- Define access schemas: company memberships, permission grants, invites, join requests.
- Define company schemas: companies, logos, branding, portability metadata.
- Define agent schemas: agents, runtime settings, API keys, config revisions, task sessions, wakeup requests.
- Define goal/project schemas: goals, projects, project goals, project workspaces, runtime services, workspace metadata.
- Define issue schemas: issues, labels, issue labels, relations, comments, read states, inbox archives, documents, revisions, attachments, work products, execution decisions.
- Define routine, trigger, routine run, asset, secret, skill, plugin, feedback, and finance schemas.
- Define compatibility projection schemas for UI-facing runs, run summaries, approval summaries, cost summaries, activity feed entries, plugin status, and budget incidents.
- Register all schemas with Smithers.
- Add query helpers or indexes for company-scoped queries, issue filters, run lists, cost windows, budget policy lookup, and activity feeds.
- Add DTO serializers matching copied Paperclip UI expectations for core entities.

## Out of Scope

- Business services beyond simple create/read helpers needed for schema tests.
- Full API routes.
- Workflow execution.

## Implementation Notes

- Do not port Paperclip's database package or migration framework.
- Treat Smithers internal tables as private. Product code should use Smithers APIs/Gateway where possible.
- Use product projection tables only where the copied UI needs stable query/filter/sort shapes.
- Keep company scoping explicit on every company-owned schema.
- Keep raw secrets out of all DTOs and projection schemas.

## Acceptance Criteria

- Schema coverage maps to every feature group in `.smithers/specs/features.md`.
- Every company-scoped entity has `companyId` unless explicitly instance-scoped.
- Smithers initializes product tables from the Zod registry on a clean database.
- DTO snapshots match copied UI expectations for companies, agents, projects, goals, issues, comments, runs, approvals, dashboard summaries, and settings.

## Verification

- Schema coverage test.
- Smithers bootstrap/table creation test.
- Critical unique/foreign-key/invariant tests.
- DTO compatibility snapshot tests.
- Secret redaction snapshot tests.
