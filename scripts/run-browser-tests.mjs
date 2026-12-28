import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const cli = createRequire(import.meta.url).resolve("@playwright/test/cli");
const args = process.argv.slice(2);
const authSpec = "auth-access-control.spec.ts";
const mode = process.env.PAPERCLIP_PLAYWRIGHT_AUTH_ACCESS_CONTROL;

function run(authenticated, tests) {
  const child = spawnSync(
    process.execPath,
    [cli, "test", "--config=tests/e2e-browser/playwright.config.ts", "--reporter=list", ...tests],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        PAPERCLIP_PLAYWRIGHT_AUTH_ACCESS_CONTROL: authenticated ? "1" : "0",
      },
    },
  );
  if (child.error) throw child.error;
  if (child.status !== 0) process.exit(child.status ?? 1);
}

// Explicit spec and grep invocations keep their requested selection.
if (mode === "1" || args.some((arg) => arg.includes(authSpec))) {
  run(true, args.length ? args : [authSpec]);
} else if (mode === "0" || args.some((arg) => arg !== "--headed")) {
  run(false, args);
} else {
  // The two application modes need different isolated server instances.
  run(false, args);
  run(true, [authSpec, ...args]);
}
