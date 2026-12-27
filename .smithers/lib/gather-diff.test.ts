import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gatherDiff } from "./gather-diff";

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), "design-review-"));
  const git = (...args: string[]) =>
    execFileSync("git", [
      "-c", "user.name=Test",
      "-c", "user.email=test@example.invalid",
      "-c", "commit.gpgSign=false",
      "-c", "core.hooksPath=/dev/null",
      ...args,
    ], { cwd, encoding: "utf8" });
  const write = (value: string) => writeFileSync(join(cwd, "view"), value + "\n");
  git("init", "-q", "-b", "topic");
  return {
    cwd, git, write,
    commit() {
      git("add", "view");
      git("commit", "-qm", "update view");
    },
    [Symbol.dispose]() {
      rmSync(cwd, { recursive: true, force: true });
    },
  };
}

test("includes staged and unstaged changes without a local main", async () => {
  using repo = fixture();
  repo.write("initial");
  repo.commit();
  repo.write("edited");
  writeFileSync(join(repo.cwd, "added"), "staged\n");
  repo.git("add", "added");
  const diff = await gatherDiff(repo.cwd);
  expect(diff).toContain("+edited");
  expect(diff).toContain("+staged");
});

test("prefers committed branch changes when available", async () => {
  using repo = fixture();
  repo.write("initial");
  repo.commit();
  repo.git("branch", "main");
  expect(await gatherDiff(repo.cwd)).toBe("");
  repo.write("branch");
  expect(await gatherDiff(repo.cwd)).toContain("+branch");
  repo.commit();
  repo.write("pending");
  const diff = await gatherDiff(repo.cwd);
  expect(diff).toContain("+branch");
  expect(diff).not.toContain("+pending");
});

test("reports a failed fallback when HEAD does not exist", async () => {
  using repo = fixture();
  await expect(gatherDiff(repo.cwd)).rejects.toThrow();
});
