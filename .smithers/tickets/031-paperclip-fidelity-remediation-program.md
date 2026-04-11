# 031 - Paperclip Fidelity Remediation Program

Status: done
Owner: remediation-program
Type: remediation
Phase: review-remediation
Depends on: 017

References:

- `.smithers/reports/2026-04-11-paperclip-smithers-diff-report.md`
- `.smithers/specs/features.md`
- `paperclip/`
- `.smithers/tickets/000-index.md`

## Goal

Change the implementation target from a Paperclip-compatible shell to a faithful Paperclip reimplementation. Smithers can remain the orchestration substrate only where the resulting behavior, route contracts, operational semantics, and test coverage match original Paperclip.

## Problem Statement

The April 11 review found that the current build copies the UI and shared DTOs but replaces large parts of Paperclip's backend, adapter, plugin, database, MCP, CLI, auth, storage, and service architecture with smaller compatibility layers. That is not acceptable for this project. The target is a faithful Paperclip product, not a thin UI-compatible clone.

## Remediation Rules

- Paperclip behavior is the source of truth unless a specific product decision says otherwise.
- Route compatibility stubs are temporary only. Each one must be replaced by a domain-backed implementation or removed.
- Generic runtime fallback is not acceptable for supported Paperclip adapter types.
- Missing packages can be reintroduced when package boundaries are part of Paperclip's operational contract.
- Smithers primitives may replace internal orchestration code only when Paperclip-visible behavior is preserved and covered by tests.
- Every known divergence must have a ticket, an owner, and a test or explicit deferral.
- Ticket 032 compile/build gate is a hard prerequisite for tickets 033 through 043; remediation implementation cannot start or merge while the gate is red.
- Release gates must fail on typecheck errors, broad compatibility fallbacks, missing supported adapters, and untriaged Paperclip test gaps.

## Remediation Ticket Order

1. `032-typecheck-build-gate.md`
2. `033-monorepo-package-topology-parity.md`
3. `034-database-schema-migration-parity.md`
4. `035-api-contract-parity-remove-ui-missing.md`
5. `036-runtime-adapter-parity.md`
6. `037-orchestration-service-parity.md`
7. `038-plugin-sdk-host-parity.md`
8. `039-mcp-server-parity.md`
9. `040-auth-access-parity.md`
10. `041-cli-parity.md`
11. `042-storage-secrets-provider-parity.md`
12. `043-ui-workspace-parity.md`
13. `044-paperclip-parity-test-matrix.md`

## Review Divergence Coverage Map

| Diff report divergence | Owning remediation tickets | Owner | Required verification anchor |
| --- | --- | --- | --- |
| Typecheck/build gate is red (`apps/server/tsconfig.json` and downstream errors) | 032 | `build-and-types` | `pnpm typecheck` and `pnpm build` pass at root and package levels |
| Monorepo package boundaries collapsed to server/ui/shared | 033 | `package-topology` | Workspace package diff against `paperclip/pnpm-workspace.yaml` plus package-level tests |
| Database schema and migrations replaced with centralized SQLite tables | 034 | `database-parity` | Ported DB package tests plus schema/migration inventory diff |
| API has broad compatibility catch-all (`ui-missing.ts`) | 035 | `api-parity` | Route inventory test proves no catch-all serves canonical Paperclip paths |
| Adapter runtime set is reduced and falls back generically | 036 | `adapter-parity` | Adapter package and server adapter tests for each supported runtime type |
| Orchestration services collapsed into `paperclip.unified` flow | 037 | `orchestration-parity` | Ported heartbeat/routines/execution-policy/approvals/workspace tests |
| Plugin SDK/host reduced to manifest plus local tool execution | 038 | `plugin-platform` | Plugin worker/host tests plus end-to-end local plugin fixture |
| MCP is embedded and direct-DB oriented | 039 | `mcp-platform` | `packages/mcp-server` tests and stdio smoke via public HTTP API |
| Auth/access is simplified compared to original Paperclip | 040 | `auth-access` | Ported invite/auth/hostname/agent-jwt/CLI-auth tests |
| CLI is reduced to a small Bun command set | 041 | `cli-platform` | Ported CLI tests plus smoke for `--help`, onboarding, doctor, import/export |
| Storage and secrets providers are reduced (local-only/shortcut crypto) | 042 | `storage-secrets` | Ported storage/redaction/check tests plus runtime secret-resolution tests |
| UI workspace has duplicate tree and can be masked by placeholders | 043 | `ui-workspace` | `git diff --no-index` parity review and Playwright regression flows |
| No full parity matrix/release gate for all features and test sources | 044 | `parity-qa` | Parity matrix inventory check and final release gate command |

## Ownership And Deferral Policy

- Tickets 032 through 044 now carry explicit owners and required verification anchors.
- Any remaining gap must be documented as an explicit deferral linked to one of these tickets before release gating can pass.
- A divergence without ticket, owner, and verification anchor is a release blocker.

## Acceptance Criteria

- The review report's reduced/incomplete bullets are each covered by one or more remediation tickets.
- The ticket index states Paperclip fidelity as the controlling rule.
- No ticket describes a compatibility stub as final behavior.
- Each remediation ticket names concrete original Paperclip source areas and test sources to use for parity.

## Verification

- Check that every item in the review report maps to at least one ticket.
- Check that `.smithers/tickets/000-index.md` includes the remediation wave.
- Check that follow-on implementation work can be sequenced without relying on unstated decisions.

## Implementation Notes (2026-04-11)

- Added the missing review artifact at `.smithers/reports/2026-04-11-paperclip-smithers-diff-report.md` and aligned its divergence inventory with this ticket's coverage map.
- Added `.smithers/reports/2026-04-11-package-test-ownership.md` to back the ownership note referenced by ticket 033.
- Confirmed remediation tickets 032 through 044 each contain:
  - explicit owner,
  - concrete "Original Paperclip Source Areas",
  - concrete "Parity Test Sources",
  - acceptance language that treats compatibility stubs as temporary only.
- Updated `.smithers/tickets/000-index.md` to make precedence explicit: Paperclip fidelity controls when remediation wave tickets and Smithers-native correction tickets overlap.

### Verification Run

- `rg -n "^# 0(3[2-9]|4[0-4]) -|^Owner: |^## Original Paperclip Source Areas|^## Parity Test Sources" .smithers/tickets/0{3,4}*.md`
- `rg -n "\.smithers/reports/2026-04-11-paperclip-smithers-diff-report.md|\.smithers/reports/2026-04-11-package-test-ownership.md" .smithers/tickets/0{3,4}*.md`
