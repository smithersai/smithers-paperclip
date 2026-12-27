import { $ } from "bun";

export async function gatherDiff(cwd = process.cwd()) {
  // A single-branch or shallow checkout may have no local main or common base.
  const base = await $`git merge-base main HEAD`.cwd(cwd).quiet().nothrow();
  if (base.exitCode === 0) {
    const diff = await $`git diff main...HEAD --`.cwd(cwd).text();
    if (diff.trim()) return diff;
  }
  return $`git diff HEAD --`.cwd(cwd).text();
}
