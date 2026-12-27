import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Run only in the server process, before any database modules load.
const parent = resolve(process.env.PAPERCLIP_E2E_INSTANCE_DIR || tmpdir());
mkdirSync(parent, { recursive: true });
process.env.INSTANCE_DIR = mkdtempSync(join(parent, "paperclip-browser-"));
process.env.SMITHERS_DB_PATH = join(process.env.INSTANCE_DIR, "smithers.db");
