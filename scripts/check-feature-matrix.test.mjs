import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./check-feature-matrix.mjs", import.meta.url));

test("a feature must have one matrix group and real verification files", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "feature-matrix-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, ".smithers/specs"), { recursive: true });
  mkdirSync(join(cwd, "tests/release-gate"), { recursive: true });
  writeFileSync(join(cwd, ".smithers/specs/features.md"), "  EXAMPLE: []");
  writeFileSync(join(cwd, "case.ts"), "test");
  const verificationPaths = ["unit", "integration", "workflow", "ui", "e2e", "smoke"]
    .map((layer) => ({ layer, path: "case.ts" }));
  const group = { name: "EXAMPLE", owner: "test", verificationPaths };
  function check(groups) {
    writeFileSync(join(cwd, "tests/release-gate/feature-test-matrix.json"), JSON.stringify({ groups }));
    return spawnSync(process.execPath, [script], { cwd, encoding: "utf8" });
  }
  assert.equal(check([group]).status, 0);
  const duplicate = check([group, group]);
  assert.equal(duplicate.status, 1);
  assert.match(duplicate.stderr, /duplicate matrix group "EXAMPLE"/);
  verificationPaths[0].path = "tests";
  const directory = check([group]);
  assert.equal(directory.status, 1);
  assert.match(directory.stderr, /missing verification file "tests"/);
});
