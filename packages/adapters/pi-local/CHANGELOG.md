# @paperclipai/adapter-pi-local

## Unreleased

- Keep the new session file after a successful retry so the next run can resume it.
- Rebuild the full prompt when a saved session is unavailable. The fresh
  attempt receives the bootstrap and heartbeat templates and the full wake payload.

## 0.3.1

### Patch Changes

- Stable release preparation for 0.3.1
- Updated dependencies
  - @paperclipai/adapter-utils@0.3.1

## 0.3.0

### Minor Changes

- Stable release preparation for 0.3.0

### Patch Changes

- Updated dependencies
  - @paperclipai/adapter-utils@0.3.0
