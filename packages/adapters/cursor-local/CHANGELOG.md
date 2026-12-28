# @paperclipai/adapter-cursor-local

## Unreleased

- Clear the unavailable session when a fresh retry returns no replacement ID.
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

## 0.2.7

### Patch Changes

- Added initial `cursor` adapter package for local Cursor CLI execution
