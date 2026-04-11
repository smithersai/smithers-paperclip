# 071 - Smithers Native Plugin Runtime

Status: todo
Owner: unassigned
Type: implementation
Phase: smithers-native-correction
Depends on:

- `024-plugin-system-core.md`
- `061-smithers-native-server-boundary.md`
- `066-routines-single-smithers-cron-path.md`

References:

- `apps/server/src/plugins/loader.ts`
- `apps/server/src/plugins/registry.ts`
- `apps/server/src/plugins/sandbox.ts`
- `apps/server/src/plugins/examples/hello-world/`
- `https://smithers.sh/components/sandbox`
- `https://smithers.sh/integrations/gateway`
- `https://smithers.sh/integrations/tools`

## Goal

Keep plugin execution inside Smithers instead of letting plugin install, job scheduling, webhooks, and tool dispatch grow into a separate worker/runtime system.

The current sandbox execution is directionally correct because it uses Smithers `<Sandbox>`. This ticket makes the whole plugin runtime follow that pattern.

## Scope

- Keep plugin tool execution inside Smithers `<Sandbox>` workflows.
- Register plugin tools through Smithers `defineTool` metadata and capability annotations.
- Run plugin jobs through Gateway cron or `paperclip.unified` routes, not a separate plugin scheduler.
- Deliver plugin webhooks into Smithers workflows/signals with durable run/event records.
- Store plugin state as product data, but mutate it only through Smithers tasks.
- Surface plugin logs, tool calls, job status, and sandbox failures through Smithers events and run inspection.
- Remove or prevent any long-lived plugin worker loop outside Smithers.
- Ensure plugin failures cannot crash the Smithers app process and are visible as failed Smithers nodes/runs.

## Out of Scope

- Designing a full third-party marketplace.
- Removing local plugin examples.

## Acceptance Criteria

- Plugin tool calls create Smithers run/node history or attach to the current Smithers run.
- Plugin scheduled jobs are visible in Gateway cron or documented Smithers schedule state.
- Plugin webhooks become Smithers workflow runs or signals.
- Plugin logs and failures are available through Smithers event/run inspection.
- No plugin execution path bypasses Smithers Sandbox or Smithers task/tool execution.

## Verification

- Test local plugin tool execution through `<Sandbox>`.
- Test plugin job schedule appears in Gateway cron and fires through Smithers.
- Test plugin webhook delivery creates a Smithers run or signal.
- Test plugin failure is recorded as a Smithers failure and does not crash the server.
