# Paperclip workflows

This private workspace contains the [workflow definitions](workflows/),
[review prompts](prompts/) and [implementation tickets](tickets/). Run the
following check from the repository root with Bun and Git installed.

```sh
bun test ./.smithers/lib/gather-diff.test.ts
```

The three tests use temporary repositories. They do not start an agent or
require a model account.

The component, prompt and ticket tests need the workspace dependencies
installed. Run them from `.smithers` so Bun loads the MDX preload.

```sh
bun test ./lib/tickets.test.ts ./components/components.test.ts
```

`discoverTickets` reports ticket filenames and numbers that match no ticket
in `unresolvedDependencies`. Check it before treating a ticket as ready.

## Which changes reach Design Review?

[Design Review](workflows/design-review.tsx) uses the same
[diff helper](lib/gather-diff.ts) for the initial pass and subsequent reviews.
A nonempty diff from the merge base of local `main` and `HEAD` takes
precedence. Commit pending edits on the topic branch to include them in
that comparison.

If the branch diff is empty or the checkout has no common base with a local
`main`, the helper uses `git diff HEAD --`. This includes staged and unstaged
edits. Stage new files to include them. A repository with no first commit
has no `HEAD`, so the review fails before it can collect a diff.
