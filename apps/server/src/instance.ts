/**
 * Local instance directory resolution.
 *
 * The instance directory stores the database, storage, secrets,
 * workspaces, plugins, and config for a single deployment.
 */

import { mkdirSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { ServerConfig } from "./config.js";

export const INSTANCE_HOME_DIR = ".paperclip/instances";
export const DEFAULT_INSTANCE_NAME = "default";
export const DEFAULT_INSTANCE_DIR = `${INSTANCE_HOME_DIR}/${DEFAULT_INSTANCE_NAME}`;

const INSTANCE_SUBDIRECTORIES = ["storage", "secrets", "workspaces", "plugins", "tmp"] as const;

export function resolveInstancePath(
  config: Pick<ServerConfig, "instanceDir">,
  options: { cwd?: string } = {},
): string {
  const cwd = options.cwd ?? process.cwd();
  const instancePath = isAbsolute(config.instanceDir)
    ? config.instanceDir
    : resolve(cwd, config.instanceDir);

  mkdirSync(instancePath, { recursive: true });
  for (const directory of INSTANCE_SUBDIRECTORIES) {
    mkdirSync(join(instancePath, directory), { recursive: true });
  }

  return instancePath;
}
