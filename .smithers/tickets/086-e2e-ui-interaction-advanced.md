# 086 - E2E Playwright: UI Interaction Advanced Features

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 006
References:

- `.smithers/specs/features.md` — UI_INTERACTION group

## Goal

Add Playwright browser tests for advanced UI interaction features: command palette, keyboard shortcuts, kanban board, theme switching, mobile navigation, inline editing, and other UX features.

## Gap Analysis

Existing tests cover onboarding wizard and sidebar navigation only. Missing coverage:

- Command palette global search (COMMAND_PALETTE_GLOBAL_SEARCH)
- Keyboard shortcuts (KEYBOARD_SHORTCUTS)
- Kanban board drag and drop (KANBAN_BOARD_DRAG_AND_DROP)
- Dark/light theme switching (DARK_LIGHT_THEME_SWITCHING)
- Issue filtering multi-facet (ISSUE_FILTERING_MULTI_FACET)
- Document autosave (DOCUMENT_AUTOSAVE)
- Document conflict resolution UI (DOCUMENT_CONFLICT_RESOLUTION)
- Breadcrumb navigation (BREADCRUMB_NAVIGATION)
- Toast notifications (TOAST_NOTIFICATIONS)
- Inline editing (INLINE_EDITING)
- My issues view (MY_ISSUES_VIEW)
- Active agents panel (ACTIVE_AGENTS_PANEL)
- Design guide page (DESIGN_GUIDE_PAGE)
- Company prefixed navigation (COMPANY_PREFIXED_NAVIGATION)

## Spec File

`tests/e2e-browser/ui-interaction-advanced.spec.ts`

## Tests to Write

1. **Command palette** — press Cmd+K, verify palette opens, type search query, verify results
2. **Keyboard shortcuts** — press shortcut key, verify expected action fires
3. **Kanban board drag and drop** — drag issue card between columns, verify status changes
4. **Theme switching** — toggle dark/light theme, verify body class or CSS variable changes
5. **Multi-facet issue filtering** — apply multiple filters (status + assignee + priority), verify results
6. **Breadcrumb navigation** — navigate to deep page, verify breadcrumbs render with correct links
7. **Toast notifications** — perform action that triggers toast, verify toast appears and dismisses
8. **My issues view** — navigate to my issues, verify only assigned issues display
9. **Active agents panel** — verify active agents sidebar panel renders with running agents
10. **Design guide page** — navigate to design guide, verify components render

## Verification

All tests pass in `npx playwright test tests/e2e-browser/ui-interaction-advanced.spec.ts`.
