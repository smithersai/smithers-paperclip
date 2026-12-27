import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "paperclip-scaffold-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sdk = path.join(root, "checkout/packages/plugins/sdk");
  for (const [dir, name] of [[sdk, "plugin-sdk"], [path.join(root, "checkout/packages/shared"), "shared"]]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "@paperclipai/" + name, version: "1.0.0" }));
  }

  function install(dir) {
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module" }));
    const entry = path.join(dir, "dist/index.js");
    fs.copyFileSync(new URL("../dist/index.js", import.meta.url), entry);
    return entry;
  }
  const cli = install(path.join(root, "node_modules/@paperclipai/create-paperclip-plugin"));
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  const run = (entry, ...args) => spawnSync(process.execPath, [entry, ...args], {
    cwd: root, encoding: "utf8", env: { PATH: bin },
  });
  return { root, cli, bin, sdk, install, run };
}

test("the npm bin symlink executes the CLI", { skip: process.platform === "win32" }, (t) => {
  const { root, bin, cli, sdk, run } = fixture(t);
  const link = path.join(bin, "create-paperclip-plugin");
  fs.symlinkSync(cli, link);
  const result = run(link);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage: create-paperclip-plugin/);

  const dir = path.join(root, "checkout/packages/plugins/examples");
  const created = run(link, "widget", "--sdk-path", sdk, "--output", dir);
  assert.equal(created.status, 0, created.stderr);
  assert.match(created.stdout, /Created plugin scaffold/);
  for (const name of ["package.json", "src/manifest.ts", "src/worker.ts", "src/ui/index.tsx"]) {
    assert.ok(fs.existsSync(path.join(dir, "widget", name)), name);
  }
});

test("direct invocation from a path containing spaces prints usage", (t) => {
  const { root, install, run } = fixture(t);
  const result = run(install(path.join(root, "with spaces")));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage: create-paperclip-plugin/);
});

test("help is a successful read-only operation", (t) => {
  const { root, cli, run } = fixture(t);
  const before = fs.readdirSync(root);
  for (const flag of ["--help", "-h"]) {
    const result = run(cli, flag);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /Usage: create-paperclip-plugin/);
  }
  assert.deepEqual(fs.readdirSync(root), before);
});

test("an installed CLI asks for a checkout instead of assuming a workspace", (t) => {
  const { root, cli, run } = fixture(t);
  const unrelated = path.join(root, "node_modules/@paperclipai/sdk");
  fs.mkdirSync(unrelated);
  fs.writeFileSync(path.join(unrelated, "package.json"), JSON.stringify({ name: "@paperclipai/sdk" }));
  for (const args of [[], ["--sdk-path", "missing"], ["--sdk-path"]]) {
    const result = run(cli, "widget", ...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--sdk-path/);
    assert.equal(fs.existsSync(path.join(root, "widget")), false);
  }
});

test("the checkout CLI scaffolds workspace projects and renders display names literally", (t) => {
  const { root, install, run } = fixture(t);
  const cli = install(path.join(root, "checkout/packages/plugins/create-paperclip-plugin"));
  const output = path.join(root, "checkout/packages/plugins/examples");
  const name = 'Acme <Beta> {v2} "Preview"';
  for (const [template, category] of [["default", "connector"], ["connector", "connector"], ["workspace", "workspace"]]) {
    const result = run(cli, "@acme/" + template, "--output", output, "--template", template, "--display-name", name);
    assert.equal(result.status, 0, result.stderr);
    const dir = path.join(output, template);
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    assert.equal(pkg.name, "@acme/" + template);
    assert.equal(pkg.devDependencies["@paperclipai/plugin-sdk"], "workspace:*");
    assert.ok(pkg.keywords.includes(category));
    const ui = fs.readFileSync(path.join(dir, "src/ui/index.tsx"), "utf8");
    const { diagnostics, outputText } = ts.transpileModule(ui, {
      fileName: "index.tsx", reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
    });
    assert.deepEqual(diagnostics.map((error) => error.messageText), []);
    assert.ok(outputText.includes("children: " + JSON.stringify(name)));
  }
});

test("a failed SDK pack leaves no project and the same command can retry", { skip: process.platform === "win32" }, (t) => {
  const { root, cli, sdk, bin, run } = fixture(t);
  const output = path.join(root, "widget");
  const before = fs.readdirSync(root);
  // A local stand-in for pnpm creates empty artifact files. Never install or build an SDK.
  fs.writeFileSync(path.join(bin, "pnpm"), [
    "#!/bin/sh",
    'if [ "$1" = build ]; then exit 0; fi',
    '[ "$1" = pack ] && [ "$2" = --pack-destination ] || exit 2',
    'case "$PWD" in',
    '  */shared) package=shared ;;',
    '  */sdk) [ -f ready ] || exit 3; package=plugin-sdk ;;',
    '  *) exit 4 ;;',
    'esac',
    ': > "$3/paperclipai-$package-1.0.0.tgz"',
  ].join("\n"), { mode: 0o755 });
  const args = ["widget", "--sdk-path", sdk, "--template", "workspace", "--category", "ui"];
  assert.equal(run(cli, ...args).status, 1);
  assert.deepEqual(fs.readdirSync(root), before);

  fs.writeFileSync(path.join(sdk, "ready"), "");
  const result = run(cli, ...args);
  assert.equal(result.status, 0, result.stderr);
  const readme = fs.readFileSync(path.join(output, "README.md"), "utf8");
  assert.ok(readme.includes(output.split(path.sep).join("/")));
  assert.ok(!readme.includes(".paperclip-plugin-"));
  const pkg = JSON.parse(fs.readFileSync(path.join(output, "package.json"), "utf8"));
  assert.ok(pkg.keywords.includes("ui"));
  for (const name of ["shared", "plugin-sdk"]) {
    const dep = pkg.devDependencies["@paperclipai/" + name];
    assert.equal(dep, "file:.paperclip-sdk/paperclipai-" + name + "-1.0.0.tgz");
    assert.ok(fs.existsSync(path.join(output, dep.slice(5))));
  }
  assert.equal(pkg.pnpm.overrides["@paperclipai/shared"], pkg.devDependencies["@paperclipai/shared"]);
  fs.writeFileSync(path.join(output, "existing"), "keep");
  assert.equal(run(cli, ...args).status, 1);
  assert.equal(fs.readFileSync(path.join(output, "existing"), "utf8"), "keep");
});
