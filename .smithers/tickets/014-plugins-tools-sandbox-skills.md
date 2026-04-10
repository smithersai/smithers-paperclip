# 014 - Plugins, Tools, Sandbox, and Company Skills

Status: todo
Owner: unassigned
Type: implementation
Phase: 13
Depends on:

- `008-smithers-agent-runtime-mapping.md`
- `011-routines-gateway-cron.md`
- `013-realtime-inbox-feedback-dashboard.md`

References:

- `.smithers/specs/plan.md` section 16
- `.smithers/specs/design.md` section 20
- `.smithers/specs/prd.md` sections 25 and 27

## Goal

Add extensibility through product plugin metadata, Smithers `defineTool()`, Smithers `<Sandbox>`, plugin job/webhook workflows, UI slots, and company skills.

## Scope

- Implement plugin manifest validation.
- Implement plugin install from npm/local.
- Implement plugin status lifecycle.
- Implement plugin config CRUD.
- Implement Smithers `defineTool()` registration for plugin tools.
- Implement Smithers `<Sandbox>` execution for plugin work that needs isolation.
- Implement plugin host service handlers for product data access.
- Implement plugin capability enforcement.
- Implement plugin event/log projections from Smithers tool and sandbox events.
- Implement plugin job scheduling and `plugin.job` workflow.
- Implement plugin webhook delivery and `plugin.webhook` workflow.
- Implement plugin tool registry and dispatch.
- Implement plugin UI slots and launchers.
- Implement plugin manager/settings UI.
- Implement company skills CRUD.
- Implement skill JSON schema, HTTP endpoint config, invocation tracking, versioning, and deactivation.
- Implement built-in skills registry endpoints.

## Out of Scope

- Porting Paperclip's plugin worker manager by default.
- Marketplace distribution.
- Strong iframe UI sandboxing unless already present and cheap to preserve.

## Implementation Notes

- Plugins are additive and must not override core approval, budget, checkout, auth, or company-boundary rules.
- A worker process is allowed only for a documented compatibility plugin that cannot run as a Smithers tool or sandboxed task.
- Plugin UI is trusted same-origin code in the first build and must be presented as such.
- Every tool wrapper checks plugin status, capability, company/agent scope, input schema, and side-effect metadata.

## Acceptance Criteria

- Operator can install, configure, disable, enable, and uninstall a plugin.
- Plugin job runs and logs are visible.
- Plugin webhook delivery is recorded.
- Plugin tool can be invoked by an authorized runtime.
- Plugin-contributed UI slot renders or fails in an isolated error boundary.
- Company skill can be created and invoked with parameter validation.
- No Paperclip plugin worker manager is ported unless explicitly documented.

## Verification

- Plugin manifest/capability tests.
- Plugin tool/sandbox failure test.
- Plugin job workflow test.
- Plugin webhook tests.
- Plugin UI smoke test.
- Company skill invocation tests.
