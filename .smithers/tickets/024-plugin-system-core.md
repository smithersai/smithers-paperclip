# 024 - Plugin System Core

Status: todo
Owner: unassigned
Type: implementation
Phase: tier-2
Depends on: 014

## Goal

Implement the core plugin lifecycle: install from npm/local, validate manifest, manage status, register tools via Smithers defineTool(), run plugin jobs and webhooks.

## Scope

- Plugin install: npm install or local path resolution, validate manifest JSON
- Manifest validation: check apiVersion, capabilities, entrypoint exists
- Plugin status lifecycle: installed → ready → disabled/error → uninstalled
- Plugin config CRUD with schema validation
- Tool registration: call Smithers defineTool() for each plugin-declared tool
- Plugin job scheduling: register jobs with Gateway cron
- Plugin job execution: `plugin.job` workflow runs the job entrypoint
- Plugin webhook delivery: receive webhook, match to plugin, deliver payload
- Plugin state persistence: key-value store scoped by plugin+scope
- Plugin entity mappings: map external entities to product entities
- Capability enforcement: check plugin has declared capability before each operation
- Plugin health diagnostics: check worker availability, last error
- Plugin UI slot contributions: declare pages/tabs/widgets, serve to UI
- Error containment: plugin failures must not crash the server

## Features Covered

- PLUGIN_INSTALLATION_NPM_AND_LOCAL
- PLUGIN_UNINSTALLATION
- PLUGIN_STATUS_TRACKING
- PLUGIN_MANIFEST_VALIDATION
- PLUGIN_CAPABILITY_VALIDATION
- PLUGIN_CONFIG_CRUD
- PLUGIN_CONFIG_TEST
- PLUGIN_HEALTH_DIAGNOSTICS
- PLUGIN_ENABLE_DISABLE
- PLUGIN_UPGRADE_DOWNGRADE
- PLUGIN_LOG_RETRIEVAL
- PLUGIN_JOB_SCHEDULING
- PLUGIN_JOB_RUN_STATUS_TRACKING
- PLUGIN_TOOL_DISPATCH
- PLUGIN_TOOL_REGISTRY
- PLUGIN_WEBHOOK_DELIVERY_TRACKING
- PLUGIN_WEBHOOK_SIGNATURE_VERIFICATION
- PLUGIN_STATE_PERSISTENCE
- PLUGIN_ENTITY_MAPPINGS
- PLUGIN_UI_SLOT_CONTRIBUTIONS

## Verification

- Test: install plugin from local path, verify manifest stored and status=installed
- Test: enable plugin, verify status=ready
- Test: disable plugin, verify status=disabled
- Test: plugin config CRUD with schema validation
- Test: plugin job executes and logs captured
- Test: plugin with invalid manifest returns validation error
- Test: uninstall plugin removes records
