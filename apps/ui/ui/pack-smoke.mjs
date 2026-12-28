import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const manifest = readFileSync(new URL("package.json", import.meta.url), "utf8");
const root = mkdtempSync(join(tmpdir(), "paperclip-ui-pack-"));
try {
  const cwd = join(root, "ui");
  mkdirSync(join(cwd, "dist"), { recursive: true });
  writeFileSync(join(cwd, "package.json"), manifest);
  writeFileSync(join(cwd, "package.dev.json"), "{}");
  writeFileSync(join(cwd, "source.ts"), "");
  writeFileSync(join(cwd, "dist/index.html"), "<!doctype html>");

  const output = execFileSync("npm", ["pack", "--offline", "--dry-run", "--json", "--ignore-scripts=false"], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: root },
  });
  const [pack] = JSON.parse(output);
  assert.equal(JSON.parse(manifest).private, true);
  assert.equal(readFileSync(join(cwd, "package.json"), "utf8"), manifest);
  assert.equal(readFileSync(join(cwd, "package.dev.json"), "utf8"), "{}");
  assert.deepEqual(pack.files.map(({ path }) => path).sort(), ["dist/index.html", "package.json"]);
} finally {
  rmSync(root, { recursive: true, force: true });
}
