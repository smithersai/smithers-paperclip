import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";

test("browser tests always start disposable servers on dedicated ports", async () => {
  for (const key of ["CI", "PAPERCLIP_PLAYWRIGHT_AUTH_ACCESS_CONTROL", "PAPERCLIP_E2E_API_PORT", "PAPERCLIP_E2E_UI_PORT"]) {
    delete process.env[key];
  }
  const { default: config } = await import("./playwright.config.ts");
  const [api, ui] = config.webServer;
  assert.equal(api.reuseExistingServer, false);
  assert.equal(ui.reuseExistingServer, false);
  assert.doesNotMatch(api.command, /rm -rf/);
  assert.match(api.command, /isolated-instance/);
  assert.equal(config.use.baseURL, ui.url);
  assert.equal(api.url, process.env.PAPERCLIP_E2E_API_BASE + "/health");
  assert.equal(ui.env.API_PROXY_TARGET, new URL(api.url).origin);
  assert.notEqual(new URL(api.url).port, "3100");
  assert.notEqual(new URL(ui.url).port, "5173");
});

test("browser fixtures have no fallback to the development servers", () => {
  for (const path of readdirSync(import.meta.dirname)) {
    if (!path.endsWith(".ts") || path === "playwright.config.ts") continue;
    assert.doesNotMatch(readFileSync(new URL(path, import.meta.url), "utf8"), /localhost:(3100|5173)\b/, path);
  }
});

test("port overrides cannot redirect company resets to development", async () => {
  for (const port of ["3100", "5173", "0", "65536", "invalid"]) {
    process.env.PAPERCLIP_E2E_API_PORT = port;
    await assert.rejects(import("./playwright.config.ts?port=" + port), /dedicated browser test port/);
  }
  delete process.env.PAPERCLIP_E2E_API_PORT;
});

test("each server gets a new directory without clearing the selected parent", async (t) => {
  const parent = mkdtempSync(join(resolve(tmpdir()), "browser test parent-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  writeFileSync(join(parent, "marker"), "keep");
  process.env.PAPERCLIP_E2E_INSTANCE_DIR = parent;
  await import("./isolated-instance.ts?first");
  const first = process.env.INSTANCE_DIR;
  assert.equal(dirname(first), parent);
  await import("./isolated-instance.ts?second");
  const second = process.env.INSTANCE_DIR;
  assert.equal(dirname(second), parent);
  assert.notEqual(first, second);
  assert.equal(process.env.SMITHERS_DB_PATH, join(second, "smithers.db"));
  assert.equal(readFileSync(join(parent, "marker"), "utf8"), "keep");
});
