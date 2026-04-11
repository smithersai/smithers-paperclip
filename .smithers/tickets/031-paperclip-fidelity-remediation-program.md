# 031 - Paperclip Fidelity Remediation Program

Status: todo
Owner: unassigned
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

## Acceptance Criteria

- The review report's reduced/incomplete bullets are each covered by one or more remediation tickets.
- The ticket index states Paperclip fidelity as the controlling rule.
- No ticket describes a compatibility stub as final behavior.
- Each remediation ticket names concrete original Paperclip source areas and test sources to use for parity.

## Verification

- Check that every item in the review report maps to at least one ticket.
- Check that `.smithers/tickets/000-index.md` includes the remediation wave.
- Check that follow-on implementation work can be sequenced without relying on unstated decisions.
