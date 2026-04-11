# 101 - E2E Vitest: LLM Text Reflection & GitHub Integration

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
References:

- `.smithers/specs/features.md` — LLM_TEXT_REFLECTION group, GITHUB_INTEGRATION group

## Goal

Add vitest e2e tests for LLM text reflection endpoints and GitHub API integration.

## Gap Analysis

Zero tests for these features.

## Test File

`apps/server/e2e/text-reflection-github.test.ts`

## Features to Cover

### LLM Text Reflection
- AGENT_CONFIGURATION_TEXT_INDEX — text index of agent configuration for LLM consumption
- ADAPTER_SPECIFIC_CONFIG_DOC — adapter-specific configuration documentation
- AGENT_ICONS_TEXT_LIST — text list of available agent icons

### GitHub Integration
- GITHUB_API_FETCH_SERVICE — GitHub API fetch service for repo operations

## Tests to Write

1. **Agent config text index** — request text index, verify it contains agent configuration
2. **Adapter config doc** — request adapter doc, verify it returns configuration docs
3. **Agent icons list** — request icons list, verify all 40+ icons returned
4. **GitHub fetch service** — verify GitHub API service can be invoked (mock external calls)

## Verification

All tests pass in `npx vitest run --config apps/server/vitest.e2e.config.ts apps/server/e2e/text-reflection-github.test.ts`.
