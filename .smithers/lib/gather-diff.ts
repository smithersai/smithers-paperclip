import { $ } from "bun";

export async function gatherDiff() {
  let diff = await $`git diff main...HEAD`.text();
  if (!diff.trim()) {
    diff = await $`git diff HEAD`.text();
  }
  return diff;
}
