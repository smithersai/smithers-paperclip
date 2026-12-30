import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mergePaperclipEnvEntries, readPaperclipEnvEntries, writePaperclipEnvEntries } from "../config/env.js";

describe("writing Paperclip settings", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "paperclip-colors-"));
    file = path.join(dir, "sample.txt");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    'say "hello"',
    "trailing\\",
    "a\\b",
    "one\\ntwo",
    "first\tsecond",
    "line\nbreak",
    "a\rb",
    "one's \"color\"",
    " red #2 ",
    "東京",
    "",
  ])("retains the value at row %# through repeated merges", (label) => {
    const start = { LABEL: label, COLOR: "#439edb" };
    writePaperclipEnvEntries(start, file);
    expect(readPaperclipEnvEntries(file)).toEqual(start);
    for (const size of ["1", "2", "3"]) {
      mergePaperclipEnvEntries({ SIZE: size }, file);
      expect(readPaperclipEnvEntries(file)).toEqual({ ...start, SIZE: size });
    }
  });

  it("leaves the file untouched when no spelling preserves the settings", () => {
    const before = "# keep this file\nSIZE=3\n";
    fs.writeFileSync(file, before);
    expect(() => mergePaperclipEnvEntries({ LABEL: "red #2\\" }, file)).toThrow(
      "Cannot represent a setting in dotenv without changing its value.",
    );
    expect(() => writePaperclipEnvEntries({ "not a name": "yellow" }, file)).toThrow(
      "Cannot save the settings without changing the parsed entries.",
    );
    expect(fs.readFileSync(file, "utf8")).toBe(before);
  });
});
