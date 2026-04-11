# 090 - E2E Vitest: Builtin Adapter Runtimes

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 008, 028, 036
References:

- `.smithers/specs/features.md` — BUILTIN_ADAPTERS group (11 adapters)

## Goal

Add vitest e2e tests verifying each builtin adapter can be discovered, configured, and (where feasible) executed against a mock or local target.

## Gap Analysis

Zero adapter runtime tests exist. The agent-lifecycle.test.ts creates agents with adapter types but does not test the adapters themselves.

## Test File

`apps/server/e2e/builtin-adapters.test.ts`

## Features to Cover

- ADAPTER_CLAUDE_ANTHROPIC — config schema, model detection
- ADAPTER_CODEX_OPENAI — config schema, model detection
- ADAPTER_CURSOR — config schema
- ADAPTER_GEMINI_GOOGLE — config schema, model detection
- ADAPTER_OPENCODE_LOCAL — config schema
- ADAPTER_PI_INFLECTION — config schema
- ADAPTER_OPENCLAW_GATEWAY — config schema, gateway auth
- ADAPTER_HTTP_GENERIC — config schema, endpoint configuration
- ADAPTER_PROCESS_LOCAL — config schema, process spawning
- ADAPTER_HERMES_LOCAL_UI — config schema
- ADAPTER_TEST_MOCK_RUNTIME — full lifecycle (this one should be fully exercisable)

## Tests to Write

1. **All adapters discoverable** — listing endpoint returns all 11 builtin adapters
2. **Config schema per adapter** — each adapter returns a valid config schema
3. **Mock adapter full lifecycle** — install, configure, enable, execute task, disable
4. **Process adapter spawn** — configure process adapter, verify it can spawn
5. **HTTP adapter endpoint** — configure HTTP adapter, verify it calls the configured URL
6. **Adapter override handling** — override builtin adapter config, verify override applies
7. **Adapter model detection** — adapters with model detection return model lists

## Verification

All tests pass in `npx vitest run --config apps/server/vitest.e2e.config.ts apps/server/e2e/builtin-adapters.test.ts`.
