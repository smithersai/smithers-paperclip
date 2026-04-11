import { Hono } from "hono";
import { AGENT_ICON_NAMES } from "@paperclipai/shared";
import { httpError } from "../helpers.js";
import type { AppEnv } from "../types.js";
import { runtimeCatalog, runtimeConfigSchema } from "../../agents/factory.js";

export function llmReflectionRoutes() {
  const app = new Hono<AppEnv>();

  app.get("/llms/agent-configuration.txt", (c) => {
    const permissionError = assertCanReadReflection(c);
    if (permissionError) return permissionError;

    const adapters = runtimeCatalog().sort((left, right) => left.type.localeCompare(right.type));
    const lines = [
      "# Paperclip Agent Configuration Index",
      "",
      "Installed adapters:",
      ...adapters.map((adapter) => `- ${adapter.type}: /api/llms/agent-configuration/${adapter.type}`),
      "",
      "Related API endpoints:",
      "- GET /api/companies/:companyId/agent-configurations",
      "- GET /api/agents/:id/configuration",
      "- POST /api/companies/:companyId/agent-hires",
      "",
      "Agent identity references:",
      "- GET /api/llms/agent-icons.txt",
      "",
      "Notes:",
      "- Sensitive values are redacted in configuration read APIs.",
      "- New hires may be created in pending_approval state depending on company settings.",
      "",
    ];

    return c.text(lines.join("\n"), 200, { "Content-Type": "text/plain; charset=utf-8" });
  });

  app.get("/llms/agent-icons.txt", (c) => {
    const permissionError = assertCanReadReflection(c);
    if (permissionError) return permissionError;

    const lines = [
      "# Paperclip Agent Icon Names",
      "",
      "Set the `icon` field on hire/create payloads to one of:",
      ...AGENT_ICON_NAMES.map((name) => `- ${name}`),
      "",
      "Example:",
      '{ "name": "SearchOps", "role": "researcher", "icon": "search" }',
      "",
    ];

    return c.text(lines.join("\n"), 200, { "Content-Type": "text/plain; charset=utf-8" });
  });

  app.get("/llms/agent-configuration/:adapterType", (c) => {
    const permissionError = assertCanReadReflection(c);
    if (permissionError) return permissionError;

    const rawAdapterType = (c.req.param("adapterType") as string | undefined) ?? "";
    const adapterType = rawAdapterType.replace(/\.txt$/i, "").trim();
    const adapter = runtimeCatalog().find((entry) => entry.type === adapterType);
    if (!adapter) {
      return c.text(`Unknown adapter type: ${adapterType}`, 404, { "Content-Type": "text/plain; charset=utf-8" });
    }

    return c.text(renderAdapterConfigDoc(adapterType), 200, { "Content-Type": "text/plain; charset=utf-8" });
  });

  return app;
}

function assertCanReadReflection(c: any): Response | null {
  const actor = c.get("actor") as { type?: string; scopes?: string[] } | undefined;
  if (!actor || actor.type === "none") {
    return httpError(c, 401, "UNAUTHORIZED", "Authentication required");
  }
  if (actor.type === "board") {
    return null;
  }
  if (actor.type === "agent" && Array.isArray(actor.scopes) && actor.scopes.includes("agents:create")) {
    return null;
  }
  return httpError(c, 403, "FORBIDDEN", "Missing permission to read agent configuration reflection");
}

function renderAdapterConfigDoc(adapterType: string): string {
  const schema = runtimeConfigSchema(adapterType);
  const lines = [
    `# ${adapterType} agent configuration`,
    "",
    `Source schema endpoint: /api/adapters/${adapterType}/config-schema`,
    "",
  ];

  if (!Array.isArray(schema.fields) || schema.fields.length === 0) {
    lines.push("No adapter-specific configuration fields are registered.");
    lines.push("");
    return lines.join("\n");
  }

  lines.push("Fields:");
  for (const field of schema.fields) {
    const required = field.required ? "required" : "optional";
    lines.push(`- ${field.key} (${field.type}, ${required})`);
    if (typeof field.hint === "string" && field.hint.trim().length > 0) {
      lines.push(`  hint: ${field.hint.trim()}`);
    }
    if (field.default !== undefined) {
      lines.push(`  default: ${serializeDefault(field.default)}`);
    }
    if (Array.isArray(field.options) && field.options.length > 0) {
      lines.push(`  options: ${field.options.map((option) => option.value).join(", ")}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

function serializeDefault(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
