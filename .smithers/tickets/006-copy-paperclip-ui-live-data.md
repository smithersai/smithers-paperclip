# 006 - Copy Paperclip Board UI with Live Data

Status: done
Owner: unassigned
Type: implementation
Phase: 5
Depends on: `005-compatibility-api-core-crud.md`
References:

- `.smithers/specs/plan.md` section 8
- `.smithers/specs/design.md` section 25
- `.smithers/specs/prd.md` sections 1.1 and 31

## Goal

Make the core product visible by using the copied Paperclip UI and adapting its data clients to the Smithers-backed compatibility API.

## Scope

- Copy/preserve layout, company rail/switcher, sidebar, mobile nav, breadcrumbs, and route tree.
- Copy onboarding wizard and adapt API clients.
- Copy dashboard and bind to compatibility dashboard DTOs.
- Copy company list/detail/settings.
- Copy agents list/detail/new and adapt runtime configuration fields to Smithers runtime settings.
- Copy org chart.
- Copy goals list/detail.
- Copy projects list/detail/workspaces.
- Copy issues list/detail.
- Copy comment thread.
- Copy documents and attachments sections.
- Copy activity page.
- Copy inbox base views.
- Copy instance settings general/experimental pages.
- Preserve shared UI error/toast handling unless tightly coupled to removed server internals.

## Out of Scope

- UI redesign.
- Advanced plugins/workspaces/costs/routines beyond placeholders needed for navigation.
- Real agent runtime execution.

## Implementation Notes

- The product compatibility requirement favors keeping existing UI behavior.
- Change UI data clients only where route/DTO compatibility would be more expensive than a small client adaptation.
- Do not replace mature Paperclip components with new components unless they are coupled to deleted internals.
- Keep existing UI tests where they assert user-visible behavior.

## Acceptance Criteria

- Empty instance routes to onboarding.
- User can create a company and agent from the UI.
- User can create and edit an issue from the UI.
- Dashboard counts reflect API data.
- Activity and inbox base views render live data/projections.
- UI does not silently swallow API errors.
- Copied Paperclip UI tests pass or have explicit compatibility-gap notes.

## Verification

- Component tests for key copied forms.
- E2E test empty onboarding.
- E2E test create company, agent, issue, and comment.
- Port relevant UI behavior tests listed in `.smithers/specs/plan.md` section 20.4.
