# 085 - E2E Playwright: Agent Advanced Features

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 005, 008, 021
References:

- `.smithers/specs/features.md` — AGENT_MANAGEMENT group

## Goal

Add Playwright browser tests for agent instructions management, memory facts, API key generation, budget assignment, configuration revisions, and other advanced agent features not covered by existing tests.

## Gap Analysis

Existing tests cover basic CRUD, status filtering, role updates, hierarchy, pause/resume/delete. Missing coverage:

- Agent instructions bundle management UI (AGENT_INSTRUCTIONS_BUNDLE_MANAGEMENT)
- Agent instructions managed vs external mode (AGENT_INSTRUCTIONS_MANAGED_MODE, AGENT_INSTRUCTIONS_EXTERNAL_MODE)
- Agent skill assignment by adapter (AGENT_SKILL_ASSIGNMENT_BY_ADAPTER)
- Agent API key generation (AGENT_API_KEY_GENERATION)
- Agent memory fact management UI (AGENT_MEMORY_FACT_MANAGEMENT)
- Agent budget assignment (AGENT_BUDGET_ASSIGNMENT)
- Agent monthly spend tracking display (AGENT_MONTHLY_SPEND_TRACKING)
- Agent configuration revisions (AGENT_CONFIGURATION_REVISIONS)
- Agent shortname collision detection (AGENT_SHORTNAME_COLLISION_DETECTION)
- Agent permissions management UI (AGENT_PERMISSIONS_MANAGEMENT)
- Agent wakeup requests (AGENT_WAKEUP_REQUESTS)

## Spec File

`tests/e2e-browser/agent-advanced.spec.ts`

## Tests to Write

1. **Agent instructions management** — open agent detail, navigate to instructions tab, verify bundle displays
2. **Agent API key generation** — generate API key from agent detail, verify key shown (pcp_ prefix)
3. **Agent memory facts** — add memory fact via API, verify it displays on agent detail
4. **Agent budget assignment** — assign budget to agent, verify budget shown on detail
5. **Agent spend tracking** — verify monthly spend section displays on agent detail
6. **Agent configuration revisions** — make config change, verify revision history shows
7. **Agent shortname collision** — try to create agent with duplicate shortname, verify error
8. **Agent permissions display** — verify permissions section renders on agent detail

## Verification

All tests pass in `npx playwright test tests/e2e-browser/agent-advanced.spec.ts`.
