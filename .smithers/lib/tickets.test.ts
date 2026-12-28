import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverTickets } from "./tickets";

function discover(dependsOn: string) {
  const dir = mkdtempSync(join(tmpdir(), "tickets-"));
  try {
    writeFileSync(join(dir, "001-a.md"), "Depends on: none\n");
    writeFileSync(join(dir, "002-b.md"), "Depends on: none\n");
    writeFileSync(join(dir, "003-c.md"), `Depends on: ${dependsOn}\n`);
    return discoverTickets(dir).find((ticket) => ticket.id === "003-c.md")!;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const dependsOn of [
  "`001-a.md`, `002-b.md`",
  "001, 002",
  "`001-a.md` and 002",
  "\n- `001-a.md`\n- `002-b.md`",
]) {
  test(`finds both dependencies in ${JSON.stringify(dependsOn)}`, () => {
    const ticket = discover(dependsOn);
    expect(ticket.dependencies).toEqual(["001-a.md", "002-b.md"]);
    expect(ticket.unresolvedDependencies).toEqual([]);
  });
}

test("reports missing filenames and numbers", () => {
  const ticket = discover("001, 099-missing.md, 098");
  expect(ticket.dependencies).toEqual(["001-a.md"]);
  expect(ticket.unresolvedDependencies).toEqual(["099-missing.md", "098"]);
});

test("none has no dependencies to report", () => {
  const ticket = discover("none");
  expect(ticket.dependencies).toEqual([]);
  expect(ticket.unresolvedDependencies).toEqual([]);
});

test("a missing ticket directory has no tickets", () => {
  expect(discoverTickets(join(tmpdir(), "tickets-does-not-exist"))).toEqual([]);
});
