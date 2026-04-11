# 032 - Typecheck and Build Gate

Status: done
Owner: build-and-types
Type: remediation
Phase: review-remediation
Depends on: none

References:

- `.smithers/reports/2026-04-11-paperclip-smithers-diff-report.md`
- `apps/server/tsconfig.json`
- `tsconfig.json`
- `package.json`
- `paperclip/package.json`
- `paperclip/server/vitest.config.ts`
- `paperclip/packages/db/package.json`

## Original Paperclip Source Areas

- `paperclip/tsconfig.base.json`
- `paperclip/tsconfig.json`
- `paperclip/server/tsconfig.json`
- `paperclip/package.json`
- `paperclip/server/vitest.config.ts`

## Parity Test Sources

- `paperclip/server/src/__tests__`
- `paperclip/cli/src/__tests__`
- `paperclip/packages/db/src/*test.ts`

## Goal

Restore a clean compile/build baseline before deeper parity work. The current server typecheck fails, so no compatibility or fidelity claim is credible until this gate is green.

## Compile Gate Contract

- Ticket 032 is a blocking prerequisite for remediation implementation tickets 033 through 043.
- If `pnpm typecheck` or `pnpm build` is red, remediation implementation work is blocked until this gate is restored.

## Scope

- Fix `apps/server/tsconfig.json` so it extends the correct root base config.
- Resolve module resolution for Smithers, Drizzle, SQLite/Postgres dependencies, and workspace packages.
- Fix TypeScript target/lib mismatches.
- Fix reported union/type errors without weakening public DTO types.
- Resolve the missing `routineDispatchConcurrencyPolicy` symbol or replace it with the Paperclip-equivalent implementation.
- Add root scripts that mirror Paperclip's expected release checks: typecheck, test, build, and smoke where available.
- Ensure CI and local commands fail fast on type errors.

## Out of Scope

- Feature parity implementation beyond what is required to compile.
- Replacing Smithers architecture decisions. Those are handled by later remediation tickets.

## Acceptance Criteria

- `pnpm --filter @paperclipai/server typecheck` passes.
- Root typecheck passes for all active workspace packages.
- Root build passes for all active workspace packages.
- No `skipLibCheck`, `any`, or unchecked casts are added solely to hide current errors.
- The compile gate is documented as a prerequisite for all remediation implementation tickets.

## Verification

- Run `pnpm typecheck`.
- Run `pnpm build`.
- Run package-level typecheck for server, UI, and shared packages.
- Record remaining non-typecheck failures in follow-up tickets, not in loose notes.
