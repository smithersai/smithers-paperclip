# 080 - E2E Playwright: Org Chart Visualization

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 005, 006
References:

- `.smithers/specs/features.md` — ORG_CHART group
- `.smithers/specs/features.md` — COMPANY_ORG_CHART_VISUALIZATION

## Goal

Add Playwright browser tests covering org chart rendering, hierarchy visualization, and interactive features.

## Gap Analysis

No existing Playwright test covers the org chart. Features missing coverage:

- SVG org chart generation (SVG_ORG_CHART_GENERATION)
- Team hierarchy visualization (TEAM_HIERARCHY_VISUALIZATION)
- Org chart status display (ORG_CHART_STATUS_DISPLAY)
- Org chart pan and zoom (ORG_CHART_PAN_AND_ZOOM)

## Spec File

`tests/e2e-browser/org-chart.spec.ts`

## Tests to Write

1. **Org chart page loads** — navigate to org chart, verify SVG renders
2. **Hierarchy display** — create agents with reportsTo hierarchy via API, verify parent-child links render
3. **Agent status badges** — verify agent status indicators display on chart nodes
4. **Pan and zoom** — verify chart container supports pan/zoom interaction (scroll or drag)
5. **Empty state** — company with no agents shows appropriate empty state

## Verification

All tests pass in `npx playwright test tests/e2e-browser/org-chart.spec.ts`.
