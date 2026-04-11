# 091 - E2E Vitest: Built-in Skills

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 014, 030
References:

- `.smithers/specs/features.md` — BUILT_IN_SKILLS group (7 skills)

## Goal

Add vitest e2e tests for built-in skill registration, availability, and basic invocation.

## Gap Analysis

Zero built-in skill tests exist. The agent-skills.test.ts covers the skill registry and agent assignment but not the built-in skills themselves.

## Test File

`apps/server/e2e/builtin-skills.test.ts`

## Features to Cover

- SKILL_PAPERCLIP_API_REFERENCE — API reference skill availability
- SKILL_PAPERCLIP_CREATE_AGENT — create-agent skill registration and schema
- SKILL_PAPERCLIP_CREATE_PLUGIN — create-plugin skill registration and schema
- SKILL_PARA_MEMORY_FILES — para memory files skill
- SKILL_OPENCODE_INTEGRATION — opencode integration skill
- SKILL_CLAUDE_INTEGRATION — claude integration skill
- SKILL_CODEX_INTEGRATION — codex integration skill

## Tests to Write

1. **Skills availability endpoint** — all 7 built-in skills returned from availability endpoint
2. **Skill index endpoint** — skills index returns definitions with schemas
3. **Skill registration** — each skill is registered with correct key format
4. **Skill schema validation** — each skill has valid parameter schema
5. **Skill agent assignment** — assign built-in skill to agent, verify it appears in agent's skills

## Verification

All tests pass in `npx vitest run --config apps/server/vitest.e2e.config.ts apps/server/e2e/builtin-skills.test.ts`.
