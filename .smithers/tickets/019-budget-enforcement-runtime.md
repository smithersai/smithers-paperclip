# 019 - Budget Enforcement at Runtime

Status: todo
Owner: unassigned
Type: implementation
Phase: tier-1
Depends on: 010

## Goal

Make budget hard stops actually block agent invocation and pause affected scopes. Currently budget policies exist in the DB but enforcement is incomplete — the heartbeat preflight checks for incidents but doesn't create them automatically when spend crosses thresholds.

## Scope

- Implement automatic budget evaluation after every cost event recording
- When a cost event pushes spend past a hard-stop threshold: create budget incident, pause affected scope (company/agent/project), cancel active runs for that scope
- Pre-invocation check: before any heartbeat starts, verify no active hard-stop incidents for the agent's company, the agent itself, or the agent's project
- Budget incident resolution: "keep_paused" leaves scope paused, "raise_and_resume" increases budget amount and resumes scope
- Wire budget evaluation into the heartbeat postprocess step
- Soft threshold warnings: create activity event when spend crosses warning percentage
- Monthly spend reset: on first invocation of new UTC month, reset `current_month_spend` to 0 for companies and agents
- API routes: POST /companies/:cid/budgets/evaluate (manual trigger), enhanced GET /companies/:cid/budgets/overview
- Dashboard: include budget utilization percentage, active incident count

## Features Covered

- BUDGET_INCIDENT_DETECTION
- BUDGET_INCIDENT_RESOLUTION
- BUDGET_PAUSE_ENFORCEMENT
- BUDGET_METRIC_TRACKING
- BUDGET_THRESHOLD_TYPES (soft warning + hard stop)
- BUDGET_ALERT_DASHBOARD
- COST_EVENT_ATTRIBUTION
- COMPANY_MONTHLY_BUDGET_WINDOW_UTC

## Verification

- Test: create budget policy with hard stop at 100 cents, record cost event of 150 cents, verify incident created and agent paused
- Test: verify paused agent cannot start heartbeat (preflight returns blocked)
- Test: resolve incident with raise_and_resume, verify agent active again
- Test: soft threshold creates warning activity but doesn't block
- Test: dashboard shows budget utilization and incident count
