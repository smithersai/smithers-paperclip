/**
 * Local instance directory resolution.
 *
 * The instance directory stores the database, storage, secrets,
 * workspaces, plugins, and config for a single deployment.
 */

import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { ServerConfig } from "./config.js";

export function resolveInstancePath(config: ServerConfig): string {
  const instancePath = resolve(process.cwd(), config.instanceDir);
  mkdirSync(instancePath, { recursive: true });
  return instancePath;
}
