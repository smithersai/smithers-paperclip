# Inactive Paperclip UI copy

The active `@paperclipai/ui` workspace is [apps/ui](../). Run
`pnpm --filter @paperclipai/ui dev` from the repository root to start it.

This nested copy is private and excluded from the pnpm workspace. Its manifest
retains workspace dependencies. A local pack is only a lifecycle check and
does not produce an installable release.

Run `node apps/ui/ui/pack-smoke.mjs` from the repository root to verify that
an offline pack dry run preserves both manifests and excludes backups and
source files. The check uses a temporary directory.
