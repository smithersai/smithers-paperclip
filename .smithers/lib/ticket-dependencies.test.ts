import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverTickets } from "./tickets";

function ticketDirectory() {
  const dir = mkdtempSync(join(tmpdir(), "ticket-dependencies-"));
  return {
    dir,
    write(id: string, content: string) {
      writeFileSync(join(dir, id), content);
    },
    discover: () => discoverTickets(dir),
    [Symbol.dispose]() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

// Every ordered subset, including an empty index and partial listings.
function* listings(ids: string[]): Generator<string[]> {
  yield [];
  for (const id of ids) {
    for (const rest of listings(ids.filter((other) => other !== id))) {
      yield [id, ...rest];
    }
  }
}

test("all implementation tickets expands in index order and excludes the owner", () => {
  using files = ticketDirectory();
  const ids = ["003-api.md", "012-ui.md", "101-cli.md"];
  const index = "000-index.md";
  let cases = 0;

  // Cross all 8 type assignments with all 16 listings of the three tickets.
  for (let mask = 0; mask < 8; mask++) {
    const implementations = ids.filter((_, i) => mask & (1 << i));
    for (const id of ids) {
      const type = implementations.includes(id) ? "implementation" : "verification";
      files.write(id, `Type: ${type}\nDepends on: all implementation tickets\n`);
    }
    for (const listed of listings(ids)) {
      const lines = listed.map((id, i) => `${i + 1}. \`${id}\``);
      files.write(index, ["Type: index", "## Ticket Order", ...lines].join("\n"));

      // The unlisted tail is already in numeric order, independent of directory order.
      const unlisted = [index, ...ids].filter((id) => !listed.includes(id));
      const order = [...listed, ...unlisted];
      const targets = order.filter((id) => implementations.includes(id));
      const actual = files.discover().map(({ id, dependencies, unresolvedDependencies }) => ({
        id, dependencies, unresolvedDependencies,
      }));
      expect(actual, JSON.stringify({ implementations, listed })).toEqual(
        order.map((id) => ({
          id,
          dependencies: id === index ? [] : targets.filter((target) => target !== id),
          unresolvedDependencies: [],
        })),
      );
      cases++;
    }
  }
  expect(cases).toBe(128);
});

test("mixed references keep the first occurrence of each resolved and missing dependency", () => {
  using files = ticketDirectory();
  files.write("001-api.md", "Type: implementation\nStatus: done");
  files.write("002-ui.md", "Type: implementation");
  files.write("003-plan.md", "Type: architecture");

  // A literal oracle for this directory. A stale filename must not fall back to its number.
  const references: [text: string, resolved: string[], missing: string[]][] = [
    ["001", ["001-api.md"], []],
    ["`001-api.md`", ["001-api.md"], []],
    ["002", ["002-ui.md"], []],
    ["003", ["003-plan.md"], []],
    ["004", [], []],
    ["all implementation tickets", ["001-api.md", "002-ui.md"], []],
    ["001-stale.md", [], ["001-stale.md"]],
    ["099", [], ["099"]],
    ["none", [], []],
  ];
  for (const first of references) {
    for (const second of references) {
      for (const third of references) {
        const sequence = [first, second, third];
        const input = `${first[0]}; ${second[0]} and ${third[0]}`;
        files.write("004-gate.md", `Type: verification\nDepends on: ${input}`);
        const gate = files.discover().find((ticket) => ticket.id === "004-gate.md");
        const resolved = sequence.flatMap(([, ids]) => ids);
        const missing = sequence.flatMap(([, , ids]) => ids);
        expect(gate?.dependencies, input).toEqual([...new Set(resolved)]);
        expect(gate?.unresolvedDependencies, input).toEqual([...new Set(missing)]);
      }
    }
  }
});

test("indexed dependencies require actual ticket files, even with a matching folder or backup", () => {
  using files = ticketDirectory();
  files.write("000-index.md", [
    "Type: index",
    "1. `003-missing.md`",
    "2. `004-folder.md`",
    "3. `005-old.md`",
    "4. `999-api.md`",
  ].join("\n"));
  mkdirSync(join(files.dir, "004-folder.md"));
  files.write("005-old.md.bak", "Type: implementation");
  files.write("999-api.md", "Type: implementation");
  files.write("001-gate.md", "Depends on: 003-missing.md, 004, 005, all implementation tickets");

  const tickets = files.discover();
  expect(tickets.map(({ id }) => id)).toEqual(["999-api.md", "000-index.md", "001-gate.md"]);
  expect(tickets[2].dependencies).toEqual(["999-api.md"]);
  expect(tickets[2].unresolvedDependencies).toEqual(["003-missing.md", "004", "005"]);
});

test("dependency lists stop at adjacent metadata and section headings in CRLF tickets", () => {
  using files = ticketDirectory();
  files.write("001-api.md", "Type: implementation");
  files.write("002-ui.md", "Type: implementation");
  const content = [
    "# Release gate",
    "Depends on:",
    "",
    "- SDK v001 and build 1001",
    "- `002-ui.md` AND 099",
    "Status: DoNe",
    "Type: Verification",
    "References:",
    "- 098",
    "Depends on:",
    "- 001",
    "## Acceptance criteria",
    "- 097",
    "Status: todo",
    "Type: implementation",
    "Depends on: 096",
  ].join("\r\n");
  files.write("003-gate.md", content);
  expect(files.discover().find((ticket) => ticket.id === "003-gate.md")).toEqual({
    id: "003-gate.md",
    slug: "003-gate",
    content,
    status: "done",
    type: "verification",
    dependencies: ["002-ui.md", "001-api.md"],
    unresolvedDependencies: ["099"],
  });
});
