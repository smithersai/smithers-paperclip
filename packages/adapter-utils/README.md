# @paperclipai/adapter-utils

This workspace package exports adapter types, session compaction policies,
transcript redaction helpers and billing inference.

## Identify the biller

```ts
import { inferOpenAiCompatibleBiller } from "@paperclipai/adapter-utils";

const biller = inferOpenAiCompatibleBiller({
  OPENAI_BASE_URL: "https://openrouter.ai/api/v1",
}); // "openrouter"
```

The helper reads a string map or `process.env` without making network requests.
It returns `"openrouter"` for a nonblank `OPENROUTER_API_KEY` or when the first
nonblank URL among `OPENAI_BASE_URL`, `OPENAI_API_BASE` and `OPENAI_API_BASE_URL`
contains `openrouter.ai`. Otherwise it returns the second argument, which
defaults to `"openai"`. Pass `null` to detect an unknown biller.

The package root can be type-checked without Node globals. Import Node-specific
process helpers separately from `@paperclipai/adapter-utils/server-utils`.

## Session compaction

Leave a numeric threshold blank to inherit the adapter default. Use an explicit
zero to disable that threshold. If a configuration previously relied on blank
values disabling compaction, replace those values with zero.

From the workspace root after `pnpm install`, run the tests with
`pnpm --filter @paperclipai/adapter-utils exec vitest run`.
