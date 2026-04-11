import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { getSqlite } from "../db/client.js";
import { nowEpoch } from "./helpers.js";

type BundleMode = "managed" | "external";

type AgentRow = {
  id: string;
  company_id: string;
  name: string;
  role?: string | null;
  title?: string | null;
  capabilities?: string | null;
  runtime_config?: string | null;
  metadata?: string | null;
};

type CompanyRow = {
  id: string;
  name: string;
  description?: string | null;
};

type BundleSettings = {
  mode: BundleMode;
  rootPath: string | null;
  entryFile: string | null;
};

type FileSummary = {
  path: string;
  size: number;
  language: string;
  markdown: boolean;
  isEntryFile: boolean;
  editable: boolean;
  deprecated: boolean;
  virtual: boolean;
};

type Bundle = {
  agentId: string;
  companyId: string;
  mode: BundleMode | null;
  rootPath: string | null;
  managedRootPath: string;
  entryFile: string;
  resolvedEntryPath: string | null;
  editable: boolean;
  warnings: string[];
  legacyPromptTemplateActive: boolean;
  legacyBootstrapPromptTemplateActive: boolean;
  files: FileSummary[];
};

type FileDetail = FileSummary & {
  content: string;
};

type ServiceOptions = {
  instanceDir?: string;
};

type UpdateBundleInput = {
  mode?: unknown;
  rootPath?: unknown;
  entryFile?: unknown;
  clearLegacyPromptTemplate?: unknown;
  import?: unknown;
  importExternal?: unknown;
  importFromPath?: unknown;
};

type UpsertFileInput = {
  path: unknown;
  content: unknown;
  clearLegacyPromptTemplate?: unknown;
};

const METADATA_KEY = "agentInstructionsBundle";
const ENTRY_CANDIDATES = ["AGENT.md", "CLAUDE.md", "instructions.md"];
const DEFAULT_ENTRY_FILE = "AGENT.md";
const LEGACY_PROMPT_PATH = ".legacy/prompt-template.md";
const LEGACY_BOOTSTRAP_PROMPT_PATH = ".legacy/bootstrap-prompt-template.md";

export class AgentInstructionServiceError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "AgentInstructionServiceError";
    this.status = status;
    this.code = code;
  }
}

export const agentInstructionService = {
  /** Ensure an agent has a default instructions bundle. */
  ensureDefaultBundle(companyId: string, agentId: string, options: ServiceOptions = {}) {
    const records = findRecords(companyId, agentId);
    if (!records) return null;
    ensureManagedDefaults(records.company, records.agent, options);
    return this.getBundle(companyId, agentId, options);
  },

  /** Fetch an agent instructions bundle. */
  getBundle(companyId: string, agentId: string, options: ServiceOptions = {}): Bundle | null {
    const records = findRecords(companyId, agentId);
    if (!records) return null;

    const settings = readBundleSettings(records.agent);
    const managedRootPath = managedInstructionsRoot(companyId, agentId, options);
    const rootPath = settings.mode === "external" ? settings.rootPath : managedRootPath;
    const editable = settings.mode === "managed";
    const warnings: string[] = [];

    if (settings.mode === "managed") {
      ensureManagedDefaults(records.company, records.agent, options);
    }

    if (settings.mode === "external") {
      if (!rootPath) {
        warnings.push("External instructions mode is missing an absolute root path.");
      } else if (!isAbsolute(rootPath)) {
        warnings.push("External instructions root path must be absolute.");
      }
    }

    const runtimeConfig = parseJsonObject(records.agent.runtime_config);
    const legacyPromptTemplate = nonEmptyString(runtimeConfig.promptTemplate);
    const legacyBootstrapPromptTemplate = nonEmptyString(runtimeConfig.bootstrapPromptTemplate);
    if (legacyPromptTemplate) {
      warnings.push("Legacy runtimeConfig.promptTemplate is active. Move it into the instructions bundle.");
    }
    if (legacyBootstrapPromptTemplate) {
      warnings.push("Legacy runtimeConfig.bootstrapPromptTemplate is active. Move it into the instructions bundle.");
    }

    const files: FileSummary[] = [];
    let resolvedEntryPath: string | null = null;
    let entryFile = settings.entryFile ?? DEFAULT_ENTRY_FILE;
    if (rootPath && isRootUsable(rootPath)) {
      const resolved = resolveEntry(rootPath, settings.entryFile);
      entryFile = resolved.entryFile;
      resolvedEntryPath = resolved.resolvedEntryPath;
      files.push(...listInstructionFiles(rootPath, entryFile, editable));
      if (!resolvedEntryPath) {
        warnings.push(`No instruction entry file found. Expected ${ENTRY_CANDIDATES.join(", ")}.`);
      }
    } else if (rootPath) {
      warnings.push(`Instructions root path does not exist or is not a directory: ${rootPath}`);
    }

    if (legacyPromptTemplate) {
      files.push(virtualLegacyFileSummary(
        LEGACY_PROMPT_PATH,
        legacyPromptTemplate.length,
        false,
      ));
    }
    if (legacyBootstrapPromptTemplate) {
      files.push(virtualLegacyFileSummary(
        LEGACY_BOOTSTRAP_PROMPT_PATH,
        legacyBootstrapPromptTemplate.length,
        false,
      ));
    }

    return {
      agentId,
      companyId,
      mode: settings.mode,
      rootPath,
      managedRootPath,
      entryFile,
      resolvedEntryPath,
      editable,
      warnings,
      legacyPromptTemplateActive: Boolean(legacyPromptTemplate),
      legacyBootstrapPromptTemplateActive: Boolean(legacyBootstrapPromptTemplate),
      files: files.sort(compareFiles(entryFile)),
    };
  },

  /** Update an agent instructions bundle. */
  updateBundle(
    companyId: string,
    agentId: string,
    input: UpdateBundleInput,
    options: ServiceOptions = {},
  ): Bundle {
    const records = requireRecords(companyId, agentId);
    const current = readBundleSettings(records.agent);
    const nextMode = normalizeMode(input.mode, current.mode);
    const nextEntryFile = normalizeOptionalRelativePath(input.entryFile, current.entryFile);
    let nextRootPath = current.rootPath;

    if ("rootPath" in input) {
      nextRootPath = normalizeRootPathInput(input.rootPath);
    }
    if (nextMode === "external") {
      if (!nextRootPath) {
        throw new AgentInstructionServiceError(
          400,
          "VALIDATION",
          "rootPath is required when mode is external",
        );
      }
      if (!isAbsolute(nextRootPath)) {
        throw new AgentInstructionServiceError(
          400,
          "VALIDATION",
          "rootPath must be an absolute path when mode is external",
        );
      }
    }

    const shouldImport = input.import === true || input.importExternal === true;
    const importFromPath = typeof input.importFromPath === "string"
      ? input.importFromPath.trim()
      : shouldImport && typeof nextRootPath === "string"
        ? nextRootPath
        : null;
    if (shouldImport && importFromPath) {
      importFilesFromExternalRoot(importFromPath, managedInstructionsRoot(companyId, agentId, options));
    }

    writeBundleSettings(records.agent, {
      mode: nextMode,
      rootPath: nextMode === "external" ? nextRootPath : null,
      entryFile: nextEntryFile,
    });

    if (input.clearLegacyPromptTemplate === true) {
      clearLegacyPromptTemplates(agentId);
    }

    if (nextMode === "managed") {
      ensureManagedDefaults(records.company, { ...records.agent, metadata: null }, options);
    }

    const bundle = this.getBundle(companyId, agentId, options);
    if (!bundle) {
      throw new AgentInstructionServiceError(404, "NOT_FOUND", "Agent not found");
    }
    return bundle;
  },

  /** Read a file from an agent instructions bundle. */
  getFile(
    companyId: string,
    agentId: string,
    relativePath: string,
    options: ServiceOptions = {},
  ): FileDetail {
    requireRecords(companyId, agentId);
    const bundle = this.getBundle(companyId, agentId, options);
    if (!bundle) {
      throw new AgentInstructionServiceError(404, "NOT_FOUND", "Agent not found");
    }

    const runtimeConfig = getAgentRuntimeConfig(agentId);
    const virtual = legacyVirtualFile(relativePath, runtimeConfig);
    if (virtual) return virtual;

    const normalizedPath = normalizeRelativePath(relativePath);
    if (!bundle.rootPath) {
      throw new AgentInstructionServiceError(404, "NOT_FOUND", "Instructions root path is not configured");
    }
    const absolutePath = resolveContainedPath(bundle.rootPath, normalizedPath);
    if (!fileExists(absolutePath)) {
      throw new AgentInstructionServiceError(404, "NOT_FOUND", "Instruction file not found");
    }

    const content = readFileSync(absolutePath, "utf8");
    return {
      ...fileSummary(normalizedPath, statSync(absolutePath).size, normalizedPath === bundle.entryFile, bundle.editable),
      content,
    };
  },

  /** Create or update a file in an agent instructions bundle. */
  saveFile(
    companyId: string,
    agentId: string,
    input: UpsertFileInput,
    options: ServiceOptions = {},
  ): FileDetail {
    requireRecords(companyId, agentId);
    const bundle = this.getBundle(companyId, agentId, options);
    if (!bundle) {
      throw new AgentInstructionServiceError(404, "NOT_FOUND", "Agent not found");
    }
    if (bundle.mode !== "managed") {
      throw new AgentInstructionServiceError(
        400,
        "INVALID_STATE",
        "Instruction files can only be edited in managed mode",
      );
    }
    if (typeof input.content !== "string") {
      throw new AgentInstructionServiceError(400, "VALIDATION", "content must be a string");
    }

    const relativePath = normalizeRelativePath(input.path);
    if (relativePath === LEGACY_PROMPT_PATH || relativePath === LEGACY_BOOTSTRAP_PROMPT_PATH) {
      throw new AgentInstructionServiceError(400, "VALIDATION", "Legacy virtual files cannot be edited");
    }
    if (!bundle.rootPath) {
      throw new AgentInstructionServiceError(500, "INTERNAL", "Managed instructions root is not configured");
    }

    const absolutePath = resolveContainedPath(bundle.rootPath, relativePath);
    mkdirSync(dirname(absolutePath), { recursive: true });
    writeFileSync(absolutePath, input.content, "utf8");

    if (input.clearLegacyPromptTemplate === true) {
      clearLegacyPromptTemplates(agentId);
    }

    const updatedBundle = this.getBundle(companyId, agentId, options);
    return {
      ...fileSummary(relativePath, Buffer.byteLength(input.content, "utf8"), relativePath === updatedBundle?.entryFile, true),
      content: input.content,
    };
  },

  /** Delete a file from an agent instructions bundle. */
  deleteFile(
    companyId: string,
    agentId: string,
    relativePath: string,
    options: ServiceOptions = {},
  ): Bundle {
    requireRecords(companyId, agentId);
    const bundle = this.getBundle(companyId, agentId, options);
    if (!bundle) {
      throw new AgentInstructionServiceError(404, "NOT_FOUND", "Agent not found");
    }
    if (bundle.mode !== "managed") {
      throw new AgentInstructionServiceError(
        400,
        "INVALID_STATE",
        "Instruction files can only be deleted in managed mode",
      );
    }

    const normalizedPath = normalizeRelativePath(relativePath);
    if (normalizedPath === bundle.entryFile) {
      throw new AgentInstructionServiceError(400, "INVALID_STATE", "Cannot delete the entry file");
    }
    if (!bundle.rootPath) {
      throw new AgentInstructionServiceError(500, "INTERNAL", "Managed instructions root is not configured");
    }

    const absolutePath = resolveContainedPath(bundle.rootPath, normalizedPath);
    if (!fileExists(absolutePath)) {
      throw new AgentInstructionServiceError(404, "NOT_FOUND", "Instruction file not found");
    }
    rmSync(absolutePath);

    const updatedBundle = this.getBundle(companyId, agentId, options);
    if (!updatedBundle) {
      throw new AgentInstructionServiceError(404, "NOT_FOUND", "Agent not found");
    }
    return updatedBundle;
  },

  /** Read the resolved entry instructions for an agent. */
  getEntryInstructions(companyId: string, agentId: string, options: ServiceOptions = {}) {
    const bundle = this.getBundle(companyId, agentId, options);
    if (!bundle?.resolvedEntryPath) {
      return null;
    }
    try {
      const lstat = lstatSync(bundle.resolvedEntryPath);
      if (!lstat.isFile() || lstat.isSymbolicLink()) return null;
      return {
        path: bundle.entryFile,
        absolutePath: bundle.resolvedEntryPath,
        content: readFileSync(bundle.resolvedEntryPath, "utf8"),
        warnings: bundle.warnings,
      };
    } catch {
      return null;
    }
  },
};

function findRecords(companyId: string, agentId: string): { agent: AgentRow; company: CompanyRow } | null {
  const db = getSqlite();
  const agent = db
    .prepare("SELECT * FROM agents WHERE id = ? AND company_id = ?")
    .get(agentId, companyId) as AgentRow | undefined;
  if (!agent) return null;
  const company = db.prepare("SELECT * FROM companies WHERE id = ?").get(companyId) as CompanyRow | undefined;
  if (!company) return null;
  return { agent, company };
}

function requireRecords(companyId: string, agentId: string): { agent: AgentRow; company: CompanyRow } {
  const records = findRecords(companyId, agentId);
  if (!records) {
    throw new AgentInstructionServiceError(404, "NOT_FOUND", "Agent not found");
  }
  return records;
}

function managedInstructionsRoot(companyId: string, agentId: string, options: ServiceOptions): string {
  const instanceDir = options.instanceDir ?? process.env.INSTANCE_DIR ?? ".paperclip";
  return resolve(process.cwd(), instanceDir, "companies", companyId, "agents", agentId, "instructions");
}

function ensureManagedDefaults(company: CompanyRow, agent: AgentRow, options: ServiceOptions) {
  const rootPath = managedInstructionsRoot(company.id, agent.id, options);
  mkdirSync(rootPath, { recursive: true });
  const entryPath = resolveContainedPath(rootPath, DEFAULT_ENTRY_FILE);
  if (!existsSync(entryPath)) {
    writeFileSync(entryPath, defaultInstructions(company, agent), "utf8");
  }
}

function defaultInstructions(company: CompanyRow, agent: AgentRow): string {
  const capabilities = parseJsonArray(agent.capabilities);
  const lines = [
    "# Agent Instructions",
    "",
    `You work at ${company.name}.`,
  ];

  if (company.description) {
    lines.push("", "## Company Context", company.description);
  }

  lines.push(
    "",
    "## Role",
    `Name: ${agent.name}`,
    `Role: ${agent.role || "general"}`,
  );
  if (agent.title) {
    lines.push(`Title: ${agent.title}`);
  }

  lines.push("", "## Capabilities");
  if (capabilities.length) {
    lines.push(...capabilities.map((capability) => `- ${capability}`));
  } else {
    lines.push("- General task execution");
    lines.push("- Status reporting");
  }

  lines.push(
    "",
    "## Operating Guidelines",
    "- Use the task context supplied in each heartbeat.",
    "- Keep status updates concise and specific.",
    "- Ask for clarification when a task is blocked by missing information.",
    "",
  );

  return lines.join("\n");
}

function readBundleSettings(agent: AgentRow): BundleSettings {
  const metadata = parseJsonObject(agent.metadata);
  const raw = objectValue(metadata[METADATA_KEY]) ?? objectValue(metadata.instructionsBundle);
  const mode = raw?.mode === "external" ? "external" : "managed";
  const rootPath = typeof raw?.rootPath === "string" && raw.rootPath.trim()
    ? raw.rootPath.trim()
    : null;
  const entryFile = typeof raw?.entryFile === "string" && raw.entryFile.trim()
    ? normalizeRelativePath(raw.entryFile)
    : null;
  return { mode, rootPath, entryFile };
}

function writeBundleSettings(agent: AgentRow, settings: BundleSettings) {
  const db = getSqlite();
  const metadata = parseJsonObject(agent.metadata);
  metadata[METADATA_KEY] = {
    mode: settings.mode,
    rootPath: settings.rootPath,
    entryFile: settings.entryFile,
  };
  db.prepare("UPDATE agents SET metadata = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify(metadata), nowEpoch(), agent.id);
}

function clearLegacyPromptTemplates(agentId: string) {
  const db = getSqlite();
  const row = db.prepare("SELECT runtime_config FROM agents WHERE id = ?").get(agentId) as { runtime_config?: string | null } | undefined;
  const runtimeConfig = parseJsonObject(row?.runtime_config);
  let changed = false;
  for (const key of ["promptTemplate", "bootstrapPromptTemplate"]) {
    if (key in runtimeConfig) {
      delete runtimeConfig[key];
      changed = true;
    }
  }
  if (!changed) return;
  db.prepare("UPDATE agents SET runtime_config = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify(runtimeConfig), nowEpoch(), agentId);
}

function getAgentRuntimeConfig(agentId: string): Record<string, unknown> {
  const row = getSqlite()
    .prepare("SELECT runtime_config FROM agents WHERE id = ?")
    .get(agentId) as { runtime_config?: string | null } | undefined;
  return parseJsonObject(row?.runtime_config);
}

function parseJsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return { ...(value as Record<string, unknown>) };
  }
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? { ...parsed }
      : {};
  } catch {
    return {};
  }
}

function parseJsonArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  }
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function normalizeMode(value: unknown, fallback: BundleMode): BundleMode {
  if (value === undefined || value === null) return fallback;
  if (value === "managed" || value === "external") return value;
  throw new AgentInstructionServiceError(400, "VALIDATION", "mode must be managed or external");
}

function normalizeRootPathInput(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") {
    throw new AgentInstructionServiceError(400, "VALIDATION", "rootPath must be a string or null");
  }
  return value.trim() || null;
}

function normalizeOptionalRelativePath(value: unknown, fallback: string | null): string | null {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "string") {
    throw new AgentInstructionServiceError(400, "VALIDATION", "entryFile must be a string");
  }
  return normalizeRelativePath(value);
}

function normalizeRelativePath(value: unknown): string {
  if (typeof value !== "string") {
    throw new AgentInstructionServiceError(400, "VALIDATION", "path must be a string");
  }
  const raw = value.trim().replace(/\\/g, "/");
  if (!raw || raw.includes("\0")) {
    throw new AgentInstructionServiceError(400, "VALIDATION", "path is required");
  }
  if (raw.startsWith("/") || /^[A-Za-z]:\//.test(raw)) {
    throw new AgentInstructionServiceError(400, "VALIDATION", "path must be relative");
  }
  const parts = raw.split("/").filter(Boolean);
  if (parts.some((part) => part === "." || part === "..")) {
    throw new AgentInstructionServiceError(400, "VALIDATION", "path cannot escape the instructions root");
  }
  const normalized = parts.join("/");
  return normalized;
}

function resolveContainedPath(rootPath: string, relativePath: string): string {
  const normalizedRoot = resolve(rootPath);
  const absolutePath = resolve(normalizedRoot, normalizeRelativePath(relativePath));
  const rel = relative(normalizedRoot, absolutePath);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new AgentInstructionServiceError(400, "VALIDATION", "path cannot escape the instructions root");
  }
  return absolutePath;
}

function isRootUsable(rootPath: string): boolean {
  try {
    const lstat = lstatSync(rootPath);
    return lstat.isDirectory() && !lstat.isSymbolicLink();
  } catch {
    return false;
  }
}

function fileExists(path: string): boolean {
  try {
    const lstat = lstatSync(path);
    return lstat.isFile() && !lstat.isSymbolicLink();
  } catch {
    return false;
  }
}

function resolveEntry(rootPath: string, configuredEntryFile: string | null): { entryFile: string; resolvedEntryPath: string | null } {
  const configured = configuredEntryFile ? normalizeRelativePath(configuredEntryFile) : null;
  if (configured) {
    const absolutePath = resolveContainedPath(rootPath, configured);
    if (fileExists(absolutePath)) {
      return { entryFile: configured, resolvedEntryPath: absolutePath };
    }
  }

  for (const candidate of ENTRY_CANDIDATES) {
    const absolutePath = resolveContainedPath(rootPath, candidate);
    if (fileExists(absolutePath)) {
      return { entryFile: candidate, resolvedEntryPath: absolutePath };
    }
  }

  return {
    entryFile: configured ?? DEFAULT_ENTRY_FILE,
    resolvedEntryPath: null,
  };
}

function listInstructionFiles(rootPath: string, entryFile: string, editable: boolean): FileSummary[] {
  const files: FileSummary[] = [];
  const root = resolve(rootPath);

  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolutePath = resolve(dir, entry.name);
      const rel = relative(root, absolutePath).split(sep).join("/");
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(absolutePath);
        continue;
      }
      if (!entry.isFile()) continue;
      const stats = statSync(absolutePath);
      files.push(fileSummary(rel, stats.size, rel === entryFile, editable));
    }
  };

  walk(root);
  return files;
}

function fileSummary(path: string, size: number, isEntryFile: boolean, editable: boolean): FileSummary {
  return {
    path,
    size,
    language: languageForPath(path),
    markdown: isMarkdown(path),
    isEntryFile,
    editable,
    deprecated: false,
    virtual: false,
  };
}

function virtualLegacyFileSummary(path: string, size: number, isEntryFile: boolean): FileSummary {
  return {
    path,
    size,
    language: "markdown",
    markdown: true,
    isEntryFile,
    editable: false,
    deprecated: true,
    virtual: true,
  };
}

function legacyVirtualFile(relativePath: string, runtimeConfig: Record<string, unknown>): FileDetail | null {
  const normalizedPath = normalizeRelativePath(relativePath);
  if (normalizedPath === LEGACY_PROMPT_PATH) {
    const content = nonEmptyString(runtimeConfig.promptTemplate) ?? "";
    return { ...virtualLegacyFileSummary(LEGACY_PROMPT_PATH, content.length, false), content };
  }
  if (normalizedPath === LEGACY_BOOTSTRAP_PROMPT_PATH) {
    const content = nonEmptyString(runtimeConfig.bootstrapPromptTemplate) ?? "";
    return { ...virtualLegacyFileSummary(LEGACY_BOOTSTRAP_PROMPT_PATH, content.length, false), content };
  }
  return null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function isMarkdown(path: string): boolean {
  return /\.mdx?$/i.test(path);
}

function languageForPath(path: string): string {
  if (isMarkdown(path)) return "markdown";
  if (/\.ya?ml$/i.test(path)) return "yaml";
  if (/\.json$/i.test(path)) return "json";
  return "text";
}

function compareFiles(entryFile: string) {
  return (a: FileSummary, b: FileSummary) => {
    if (a.path === entryFile) return -1;
    if (b.path === entryFile) return 1;
    if (a.deprecated !== b.deprecated) return a.deprecated ? 1 : -1;
    return a.path.localeCompare(b.path);
  };
}

function importFilesFromExternalRoot(sourceRoot: string, managedRoot: string) {
  if (!isAbsolute(sourceRoot)) {
    throw new AgentInstructionServiceError(400, "VALIDATION", "importFromPath must be an absolute path");
  }
  if (!isRootUsable(sourceRoot)) {
    throw new AgentInstructionServiceError(404, "NOT_FOUND", "External import path was not found");
  }
  mkdirSync(managedRoot, { recursive: true });
  for (const file of listInstructionFiles(sourceRoot, DEFAULT_ENTRY_FILE, false)) {
    const sourcePath = resolveContainedPath(sourceRoot, file.path);
    const targetPath = resolveContainedPath(managedRoot, file.path);
    mkdirSync(dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, readFileSync(sourcePath));
  }
}
