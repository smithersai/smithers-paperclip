# 003 - Thin Domain Services and Invariants

Status: todo
Owner: unassigned
Type: implementation
Phase: 2
Depends on: `002-product-schemas-compatibility-dtos.md`
References:

- `.smithers/specs/plan.md` section 5
- `.smithers/specs/design.md` section 7
- `.smithers/specs/prd.md` sections 6-20

## Goal

Implement thin product domain services that enforce business invariants and prepare Smithers calls without rebuilding Paperclip's custom orchestration subsystems.

## Scope

- Implement services for companies, agents, goals, projects, issues, documents, assets, routines, secrets, instance settings, and plugin metadata.
- Implement approval, cost, budget, activity, and run projection services as compatibility/projection layers over Smithers where applicable.
- Implement shared redaction utilities.
- Implement idempotency helpers for product side effects.
- Implement Smithers event/progress projection helpers for UI-facing activity, runs, costs, approvals, and dashboard data.
- Enforce actor-independent invariants:
  - company boundary ownership.
  - reporting cycle prevention.
  - agent shortname uniqueness.
  - terminated and pending-approval restrictions.
  - single assignee issues.
  - in-progress issues require assignees.
  - atomic checkout conflict behavior.
  - blocking relation cycle prevention.
  - project/goal fallback.
  - budget incident idempotency.
  - secret redaction.

## Out of Scope

- Auth/session implementation.
- Route layer.
- Smithers workflow definitions.
- Copied UI integration.

## Implementation Notes

- Services are the only path for product business mutations.
- Services should not rebuild workflow orchestration, retries, approval waits, event persistence, cost/token tracking, cron, runtime execution, or plugin isolation.
- If state is only needed for workflow resume or lifecycle inspection, keep it in Smithers.
- If state is needed for copied UI filtering/sorting/counting, expose a compatibility projection.

## Acceptance Criteria

- Services can create a company, CEO agent, project, goal, issue, comment, routine, and compatibility projection.
- Invalid cross-company operations fail consistently.
- Concurrent checkout has exactly one winner.
- Redaction prevents raw secrets in returned DTOs, activity projections, run projections, and logs.
- Services delegate durable execution, approval waits, cost events, scheduling, and run events to Smithers interfaces.

## Verification

- Unit tests for each invariant.
- Transactional concurrency test for checkout.
- Redaction snapshot tests.
- Idempotency tests for projection updates.
