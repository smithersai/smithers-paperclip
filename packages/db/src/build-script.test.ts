import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

it("mirrors migrations into dist when rebuilding without a clean", () => {
  const packageJson = JSON.parse(
    fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { scripts: { build: string } };
  const copyStep = packageJson.scripts.build.split("&& tsc && ")[1];
  if (!copyStep) throw new Error("Could not find the migration copy step in the build script");

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "paperclip-db-build-"));
  const source = path.join(tempDir, "src", "migrations");
  const output = path.join(tempDir, "dist", "migrations");
  try {
    fs.mkdirSync(source, { recursive: true });
    fs.mkdirSync(path.join(tempDir, "dist"));
    fs.writeFileSync(path.join(source, "0000_first.sql"), "SELECT 1;");
    execSync(copyStep, { cwd: tempDir });
    fs.unlinkSync(path.join(source, "0000_first.sql"));
    fs.writeFileSync(path.join(source, "0001_second.sql"), "SELECT 2;");
    execSync(copyStep, { cwd: tempDir });

    expect(fs.readdirSync(output).sort()).toEqual(["0001_second.sql"]);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
