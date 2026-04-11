import { stat } from "node:fs/promises";
import { basename, extname, relative, resolve, sep } from "node:path";
import { getSqlite } from "../domain/db/client.js";
import { pluginRegistryService } from "./registry.js";

type UiAssetResolution =
  | {
      ok: true;
      filePath: string;
      contentType: string;
    }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
    };

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isRuntimeStatus(status: string): boolean {
  return status === "installed" || status === "ready";
}

function decodePathSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalizeAssetPath(rawPath: string): string {
  const decoded = decodePathSegment(rawPath).replaceAll("\\", "/");
  const stripped = decoded.replace(/^\/+/, "");
  return stripped.trim() || "index.js";
}

function assertInsideDirectory(rootPath: string, candidatePath: string): boolean {
  const rel = relative(rootPath, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep));
}

function contentTypeForPath(filePath: string): string {
  const extension = extname(filePath).toLowerCase();
  switch (extension) {
    case ".js":
    case ".mjs":
    case ".cjs":
      return "application/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    default:
      return "application/octet-stream";
  }
}

function resolveUiEntrypoint(plugin: ReturnType<typeof pluginRegistryService.getPlugin>): string | null {
  if (!plugin || !plugin.packagePath) return null;
  const manifest = isObject(plugin.manifestJson) ? plugin.manifestJson : {};
  const entrypoints = isObject(manifest.entrypoints) ? manifest.entrypoints : {};
  const uiRelative = typeof entrypoints.ui === "string" && entrypoints.ui.trim() !== ""
    ? entrypoints.ui.trim()
    : null;
  if (!uiRelative) return null;
  return resolve(plugin.packagePath, uiRelative);
}

export async function resolvePluginUiAsset(
  pluginIdOrKey: string,
  rawAssetPath: string,
): Promise<UiAssetResolution> {
  const db = getSqlite();
  const plugin = pluginRegistryService.getPlugin(db, pluginIdOrKey);
  if (!plugin) {
    return {
      ok: false,
      status: 404,
      code: "NOT_FOUND",
      message: "Plugin not found",
    };
  }

  if (!isRuntimeStatus(plugin.status)) {
    return {
      ok: false,
      status: 409,
      code: "PLUGIN_UNAVAILABLE",
      message: `Plugin ${plugin.pluginKey} is ${plugin.status}`,
    };
  }

  const uiEntrypoint = resolveUiEntrypoint(plugin);
  if (!uiEntrypoint) {
    return {
      ok: false,
      status: 404,
      code: "UI_NOT_FOUND",
      message: "Plugin does not declare a UI entrypoint",
    };
  }

  const uiStat = await stat(uiEntrypoint).catch(() => null);
  if (!uiStat || (!uiStat.isDirectory() && !uiStat.isFile())) {
    return {
      ok: false,
      status: 404,
      code: "UI_NOT_FOUND",
      message: "Plugin UI entrypoint path is missing",
    };
  }

  const requestedPath = normalizeAssetPath(rawAssetPath);
  let filePath: string;

  if (uiStat.isFile()) {
    const entryFile = basename(uiEntrypoint);
    if (!(requestedPath === entryFile || requestedPath === "index.js")) {
      return {
        ok: false,
        status: 404,
        code: "ASSET_NOT_FOUND",
        message: "Plugin UI asset not found",
      };
    }
    filePath = uiEntrypoint;
  } else {
    filePath = resolve(uiEntrypoint, requestedPath);
    if (!assertInsideDirectory(uiEntrypoint, filePath)) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_PATH",
        message: "Invalid plugin UI asset path",
      };
    }
  }

  const fileStat = await stat(filePath).catch(() => null);
  if (!fileStat?.isFile()) {
    return {
      ok: false,
      status: 404,
      code: "ASSET_NOT_FOUND",
      message: "Plugin UI asset not found",
    };
  }

  return {
    ok: true,
    filePath,
    contentType: contentTypeForPath(filePath),
  };
}
