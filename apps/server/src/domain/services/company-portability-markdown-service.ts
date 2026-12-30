import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import {
  portabilityService,
  type CollisionStrategy,
  type PortabilityInclude,
  type PortabilityPackage,
} from "./portability-service.js";

type Row = Record<string, any>;

export type CompanyPortabilityInclude = {
  company: boolean;
  agents: boolean;
  projects: boolean;
  issues: boolean;
  skills: boolean;
};

export type CompanyPortabilityFileEntry =
  | string
  | {
      encoding: "base64";
      data: string;
      contentType?: string | null;
    };

export type CompanyPortabilityManifest = {
  schemaVersion: number;
  generatedAt: string;
  source: {
    companyId: string;
    companyName: string;
  } | null;
  includes: CompanyPortabilityInclude;
  company: {
    path: string;
    name: string;
    description: string | null;
    brandColor: string | null;
    logoPath: string | null;
    requireBoardApprovalForNewAgents: boolean;
    feedbackDataSharingEnabled: boolean;
    feedbackDataSharingConsentAt: string | null;
    feedbackDataSharingConsentByUserId: string | null;
    feedbackDataSharingTermsVersion: string | null;
  } | null;
  sidebar: {
    agents: string[];
    projects: string[];
  } | null;
  agents: Array<{
    slug: string;
    name: string;
    path: string;
    skills: string[];
    role: string;
    title: string | null;
    icon: string | null;
    capabilities: string | null;
    reportsToSlug: string | null;
    adapterType: string;
    adapterConfig: Record<string, unknown>;
    runtimeConfig: Record<string, unknown>;
    permissions: Record<string, unknown>;
    budgetMonthlyCents: number;
    metadata: Record<string, unknown> | null;
  }>;
  skills: Array<{
    key: string;
    slug: string;
    name: string;
    path: string;
    description: string | null;
    sourceType: string;
    sourceLocator: string | null;
    sourceRef: string | null;
    trustLevel: string | null;
    compatibility: string | null;
    metadata: Record<string, unknown> | null;
    fileInventory: Array<{ path: string; kind: string }>;
  }>;
  projects: Array<{
    slug: string;
    name: string;
    path: string;
    description: string | null;
    ownerAgentSlug: string | null;
    leadAgentSlug: string | null;
    targetDate: string | null;
    color: string | null;
    status: string | null;
    env: Record<string, unknown> | null;
    executionWorkspacePolicy: Record<string, unknown> | null;
    workspaces: Array<{
      key: string;
      name: string;
      sourceType: string | null;
      repoUrl: string | null;
      repoRef: string | null;
      defaultRef: string | null;
      visibility: string | null;
      setupCommand: string | null;
      cleanupCommand: string | null;
      metadata: Record<string, unknown> | null;
      isPrimary: boolean;
    }>;
    metadata: Record<string, unknown> | null;
  }>;
  issues: Array<{
    slug: string;
    identifier: string | null;
    title: string;
    path: string;
    projectSlug: string | null;
    projectWorkspaceKey: string | null;
    assigneeAgentSlug: string | null;
    description: string | null;
    recurring: boolean;
    routine: {
      concurrencyPolicy: string | null;
      catchUpPolicy: string | null;
      variables?: unknown[] | null;
      triggers: Array<{
        kind: string;
        label: string | null;
        enabled: boolean;
        cronExpression: string | null;
        timezone: string | null;
        signingMode: string | null;
        replayWindowSec: number | null;
      }>;
    } | null;
    legacyRecurrence: Record<string, unknown> | null;
    status: string | null;
    priority: string | null;
    labelIds: string[];
    billingCode: string | null;
    executionWorkspaceSettings: Record<string, unknown> | null;
    assigneeAdapterOverrides: Record<string, unknown> | null;
    metadata: Record<string, unknown> | null;
  }>;
  envInputs: Array<{
    key: string;
    description: string | null;
    agentSlug: string | null;
    projectSlug: string | null;
    kind: "secret" | "plain";
    requirement: "required" | "optional";
    defaultValue: string | null;
    portability: "portable" | "system_dependent";
  }>;
};

export type CompanyPortabilityExportResult = {
  rootPath: string;
  manifest: CompanyPortabilityManifest;
  files: Record<string, CompanyPortabilityFileEntry>;
  warnings: string[];
  paperclipExtensionPath: string;
};

export type CompanyPortabilityExportPreviewResult = CompanyPortabilityExportResult & {
  fileInventory: Array<{
    path: string;
    kind: "company" | "agent" | "skill" | "project" | "issue" | "extension" | "readme" | "other";
  }>;
  counts: {
    files: number;
    agents: number;
    skills: number;
    projects: number;
    issues: number;
  };
};

export type CompanyPortabilityPreviewRequest = {
  source:
    | {
        type: "inline";
        rootPath?: string | null;
        files: Record<string, CompanyPortabilityFileEntry>;
      }
    | {
        type: "github";
        url: string;
      };
  include?: Partial<CompanyPortabilityInclude>;
  target:
    | {
        mode: "new_company";
        newCompanyName?: string | null;
      }
    | {
        mode: "existing_company";
        companyId: string;
      };
  agents?: "all" | string[];
  collisionStrategy?: CollisionStrategy;
  nameOverrides?: Record<string, string>;
  selectedFiles?: string[];
};

export type CompanyPortabilityPreviewResult = {
  include: CompanyPortabilityInclude;
  targetCompanyId: string | null;
  targetCompanyName: string | null;
  collisionStrategy: CollisionStrategy;
  selectedAgentSlugs: string[];
  plan: {
    companyAction: "none" | "create" | "update";
    agentPlans: Array<{
      slug: string;
      action: "create" | "update" | "skip";
      plannedName: string;
      existingAgentId: string | null;
      reason: string | null;
    }>;
    projectPlans: Array<{
      slug: string;
      action: "create" | "update" | "skip";
      plannedName: string;
      existingProjectId: string | null;
      reason: string | null;
    }>;
    issuePlans: Array<{
      slug: string;
      action: "create" | "skip";
      plannedTitle: string;
      reason: string | null;
    }>;
  };
  manifest: CompanyPortabilityManifest;
  files: Record<string, CompanyPortabilityFileEntry>;
  envInputs: CompanyPortabilityManifest["envInputs"];
  warnings: string[];
  errors: string[];
};

export type CompanyPortabilityImportRequest = CompanyPortabilityPreviewRequest & {
  adapterOverrides?: Record<
    string,
    {
      adapterType: string;
      adapterConfig?: Record<string, unknown>;
    }
  >;
};

export type CompanyPortabilityImportResult = {
  company: {
    id: string;
    name: string;
    action: "created" | "updated" | "unchanged";
  };
  agents: Array<{
    slug: string;
    id: string | null;
    action: "created" | "updated" | "skipped";
    name: string;
    reason: string | null;
  }>;
  projects: Array<{
    slug: string;
    id: string | null;
    action: "created" | "updated" | "skipped";
    name: string;
    reason: string | null;
  }>;
  envInputs: CompanyPortabilityManifest["envInputs"];
  warnings: string[];
};

type ParsedPortableSource = {
  rootPath: string | null;
  files: Record<string, CompanyPortabilityFileEntry>;
  warnings: string[];
  errors: string[];
};

type ParsedPortableBundle = {
  rootPath: string;
  files: Record<string, CompanyPortabilityFileEntry>;
  manifest: CompanyPortabilityManifest;
  packageData: PortabilityPackage;
  companyFilePath: string;
  warnings: string[];
  errors: string[];
};

type LegacyInclude = PortabilityPackage["includes"];

const MARKDOWN_SCHEMA = "agentcompanies/v1";
const PAPERCLIP_SCHEMA = "paperclip/v1";
const PAPERCLIP_EXTENSION_PATH = ".paperclip.yaml";

const DEFAULT_INCLUDE: CompanyPortabilityInclude = {
  company: true,
  agents: true,
  projects: true,
  issues: true,
  skills: true,
};

export const companyPortabilityMarkdownService = {
  exportBundle(
    companyId: string,
    input: { include?: Partial<CompanyPortabilityInclude> } = {},
  ): CompanyPortabilityExportResult {
    const include = normalizeInclude(input.include);
    const packageData = portabilityService.exportCompany(companyId, {
      include: toLegacyInclude(include),
    });
    const { manifest, files } = bundleFromPackage(packageData, include);

    return {
      rootPath: safeSlug(manifest.source?.companyName ?? packageData.source.companyName) || "company-package",
      manifest,
      files,
      warnings: [...packageData.warnings],
      paperclipExtensionPath: PAPERCLIP_EXTENSION_PATH,
    };
  },

  previewExport(
    companyId: string,
    input: { include?: Partial<CompanyPortabilityInclude> } = {},
  ): CompanyPortabilityExportPreviewResult {
    const bundle = this.exportBundle(companyId, input);
    const fileInventory = Object.keys(bundle.files)
      .sort((a, b) => a.localeCompare(b))
      .map((path) => ({
        path,
        kind: classifyPortableFileKind(path),
      }));

    return {
      ...bundle,
      fileInventory,
      counts: {
        files: fileInventory.length,
        agents: bundle.manifest.agents.length,
        skills: bundle.manifest.skills.length,
        projects: bundle.manifest.projects.length,
        issues: bundle.manifest.issues.length,
      },
    };
  },

  previewImport(input: CompanyPortabilityPreviewRequest): CompanyPortabilityPreviewResult {
    const include = normalizeInclude(input.include);
    const selectedFiles = normalizeSelectedFiles(input.selectedFiles);
    const parse = parseBundleFromSource(input.source, {
      include,
      selectedAgentSlugs: normalizeAgentSelection(input.agents),
      selectedFiles,
    });

    const targetCompanyId = input.target.mode === "existing_company" ? input.target.companyId : null;
    const targetCompanyName = targetCompanyId
      ? resolveCompanyName(targetCompanyId)
      : null;
    const collisionStrategy = normalizeCollisionStrategy(input.collisionStrategy);

    if (parse.errors.length > 0) {
      return {
        include,
        targetCompanyId,
        targetCompanyName,
        collisionStrategy,
        selectedAgentSlugs: parse.manifest.agents.map((agent) => agent.slug),
        plan: {
          companyAction: targetCompanyId ? "none" : "create",
          agentPlans: [],
          projectPlans: [],
          issuePlans: [],
        },
        manifest: parse.manifest,
        files: parse.files,
        envInputs: parse.manifest.envInputs,
        warnings: parse.warnings,
        errors: parse.errors,
      };
    }

    const preview = portabilityService.previewImport({
      package: parse.packageData,
      targetCompanyId,
      collisionStrategy,
      include: toLegacyInclude(include),
    });

    const collisionsByTypeAndKey = new Map<string, Row>();
    for (const collision of preview.collisions ?? []) {
      collisionsByTypeAndKey.set(`${collision.type}:${collision.key}`, collision);
    }

    const nameOverrides = normalizeNameOverrides(input.nameOverrides);

    const occupied = new Set<string>();
    const requested = new Set<string>();
    if (targetCompanyId && collisionStrategy === "rename" && parse.manifest.agents.length > 0) {
      const rows = getSqlite().prepare("SELECT name FROM agents WHERE company_id = ?")
        .all(targetCompanyId) as { name: string }[];
      for (const row of rows) occupied.add(row.name);
      // Never claim a later agent's explicit choice as an automatic suffix.
      for (const agent of parse.manifest.agents) requested.add(nameOverrides[agent.slug] ?? agent.name);
    }

    const agentPlans = parse.manifest.agents.map((agent) => {
      const collision = collisionsByTypeAndKey.get(`agent:${agent.slug}`);
      const action: CompanyPortabilityPreviewResult["plan"]["agentPlans"][number]["action"] = collision
        ? collisionStrategy === "skip"
          ? "skip"
          : collisionStrategy === "replace"
            ? "update"
            : "create"
        : "create";
      const requestedName = nameOverrides[agent.slug] ?? agent.name;
      let plannedName = requestedName;
      if (targetCompanyId && collisionStrategy === "rename" && occupied.has(plannedName)) {
        let suffix = 2;
        do {
          plannedName = `${requestedName} (${suffix++})`;
        } while (occupied.has(plannedName) || requested.has(plannedName));
      }
      occupied.add(plannedName);
      const reason = collision
        ? collisionStrategy === "skip"
          ? "Existing agent kept"
          : collisionStrategy === "replace"
            ? "Existing agent will be replaced"
            : "Agent will be imported with a unique slug"
        : plannedName !== requestedName ? "Agent will be imported with a unique name" : null;

      return {
        slug: agent.slug,
        action,
        plannedName,
        existingAgentId: collision ? String(collision.existingId) : null,
        reason,
      };
    });

    const projectPlans = parse.manifest.projects.map((project) => {
      const collision = collisionsByTypeAndKey.get(`project:${project.slug}`);
      const action: CompanyPortabilityPreviewResult["plan"]["projectPlans"][number]["action"] = collision
        ? collisionStrategy === "skip"
          ? "skip"
          : collisionStrategy === "replace"
            ? "update"
            : "create"
        : "create";
      const plannedName = nameOverrides[project.slug] ?? project.name;
      const reason = collision
        ? collisionStrategy === "skip"
          ? "Existing project kept"
          : collisionStrategy === "replace"
            ? "Existing project will be replaced"
            : "Project will be imported with a unique slug"
        : null;

      return {
        slug: project.slug,
        action,
        plannedName,
        existingProjectId: collision ? String(collision.existingId) : null,
        reason,
      };
    });

    const issuePlans = parse.manifest.issues.map((issue) => {
      const collision = collisionsByTypeAndKey.get(`issue:${issue.title}`);
      const action: CompanyPortabilityPreviewResult["plan"]["issuePlans"][number]["action"] =
        collision && collisionStrategy === "skip" ? "skip" : "create";
      const reason = collision
        ? collisionStrategy === "skip"
          ? "Existing issue kept"
          : "Issue title collision handled by create strategy"
        : null;
      return {
        slug: issue.slug,
        action,
        plannedTitle: issue.title,
        reason,
      };
    });

    const companyAction = targetCompanyId
      ? include.company && (selectedFiles === null || selectedFiles.has(parse.companyFilePath))
        ? "update"
        : "none"
      : "create";

    return {
      include,
      targetCompanyId,
      targetCompanyName,
      collisionStrategy,
      selectedAgentSlugs: parse.manifest.agents.map((agent) => agent.slug),
      plan: {
        companyAction,
        agentPlans,
        projectPlans,
        issuePlans,
      },
      manifest: parse.manifest,
      files: parse.files,
      envInputs: parse.manifest.envInputs,
      warnings: dedupeStrings([...parse.warnings, ...preview.warnings]),
      errors: [...parse.errors, ...preview.errors],
    };
  },

  importBundle(input: CompanyPortabilityImportRequest): CompanyPortabilityImportResult {
    const preview = this.previewImport(input);
    if (preview.errors.length > 0) {
      throw new Error(preview.errors.join("\n"));
    }

    const include = preview.include;
    const parse = parseBundleFromSource(input.source, {
      include,
      selectedAgentSlugs: new Set(preview.selectedAgentSlugs),
      selectedFiles: normalizeSelectedFiles(input.selectedFiles),
      nameOverrides: normalizeNameOverrides(input.nameOverrides),
      agentNames: new Map(preview.plan.agentPlans.map((plan) => [plan.slug, plan.plannedName])),
      adapterOverrides: input.adapterOverrides ?? {},
    });

    if (parse.errors.length > 0) {
      throw new Error(parse.errors.join("\n"));
    }

    const collisionStrategy = normalizeCollisionStrategy(input.collisionStrategy);
    const targetCompanyId = input.target.mode === "existing_company" ? input.target.companyId : undefined;
    const newCompanyName = input.target.mode === "new_company"
      ? input.target.newCompanyName ?? undefined
      : undefined;

    const result = portabilityService.importApply({
      package: parse.packageData,
      targetCompanyId,
      newCompanyName,
      collisionStrategy,
      include: toLegacyInclude(include),
    });

    if (!result.valid || !result.company.id) {
      throw new Error(result.errors.join("\n") || "Import failed");
    }

    const agentPlanBySlug = new Map(preview.plan.agentPlans.map((plan) => [plan.slug, plan]));
    const projectPlanBySlug = new Map(preview.plan.projectPlans.map((plan) => [plan.slug, plan]));

    const agents = parse.manifest.agents.map((agent) => {
      const plan = agentPlanBySlug.get(agent.slug);
      const packageAgent = parse.packageData.entities.agents.find((entity) => entity.urlKey === agent.slug);
      const mappedId = packageAgent ? result.idMap.agents[String(packageAgent.id)] ?? null : null;
      const action: CompanyPortabilityImportResult["agents"][number]["action"] = plan?.action === "skip"
        ? "skipped"
        : plan?.action === "update"
          ? "updated"
          : "created";
      return {
        slug: agent.slug,
        id: mappedId,
        action,
        name: plan?.plannedName ?? agent.name,
        reason: plan?.reason ?? null,
      };
    });

    const projects = parse.manifest.projects.map((project) => {
      const plan = projectPlanBySlug.get(project.slug);
      const packageProject = parse.packageData.entities.projects.find((entity) => entity.urlKey === project.slug);
      const mappedId = packageProject ? result.idMap.projects[String(packageProject.id)] ?? null : null;
      const action: CompanyPortabilityImportResult["projects"][number]["action"] = plan?.action === "skip"
        ? "skipped"
        : plan?.action === "update"
          ? "updated"
          : "created";
      return {
        slug: project.slug,
        id: mappedId,
        action,
        name: plan?.plannedName ?? project.name,
        reason: plan?.reason ?? null,
      };
    });

    return {
      company: {
        id: result.company.id,
        name: result.company.name ?? "Imported company",
        action: result.company.action === "created"
          ? "created"
          : result.company.action === "merged"
            ? "updated"
            : "unchanged",
      },
      agents,
      projects,
      envInputs: preview.envInputs,
      warnings: dedupeStrings([...preview.warnings, ...result.warnings]),
    };
  },
};

function bundleFromPackage(
  packageData: PortabilityPackage,
  include: CompanyPortabilityInclude,
): {
  manifest: CompanyPortabilityManifest;
  files: Record<string, CompanyPortabilityFileEntry>;
} {
  const agentSlugById = new Map<string, string>();
  const projectSlugById = new Map<string, string>();
  const workspaceKeyById = new Map<string, string>();

  const agents = packageData.entities.agents
    .map((agent) => {
      const slug = safeSlug(String(agent.urlKey ?? agent.name ?? agent.id));
      agentSlugById.set(String(agent.id), slug);
      return {
        slug,
        name: String(agent.name ?? slug),
        path: `agents/${slug}/AGENT`,
        skills: normalizeStringArray((agent.metadata as Row | undefined)?.skills),
        role: String(agent.role ?? "general"),
        title: nullableString(agent.title),
        icon: nullableString(agent.icon),
        capabilities: null,
        reportsToSlug: agent.reportsTo ? agentSlugById.get(String(agent.reportsTo)) ?? safeSlug(String(agent.reportsTo)) : null,
        adapterType: String(agent.adapterType ?? agent.runtimeType ?? "claude_local"),
        adapterConfig: asObject(agent.runtimeConfig ?? agent.adapterConfig),
        runtimeConfig: asObject(agent.runtimeConfig ?? agent.adapterConfig),
        permissions: asObject(agent.permissions),
        budgetMonthlyCents: Number(agent.budgetMonthlyCents ?? 0),
        metadata: asNullableObject(agent.metadata),
      };
    })
    .sort((a, b) => a.slug.localeCompare(b.slug));

  const workspacesByProjectId = new Map<string, Row[]>();
  for (const workspace of packageData.entities.projectWorkspaces) {
    const key = safeSlug(String(workspace.sharedKey ?? workspace.id));
    workspaceKeyById.set(String(workspace.id), key);
    const projectId = String(workspace.projectId ?? "");
    const list = workspacesByProjectId.get(projectId) ?? [];
    list.push(workspace);
    workspacesByProjectId.set(projectId, list);
  }

  const projects = packageData.entities.projects
    .map((project) => {
      const slug = safeSlug(String(project.urlKey ?? project.name ?? project.id));
      projectSlugById.set(String(project.id), slug);
      const workspaces = (workspacesByProjectId.get(String(project.id)) ?? [])
        .map((workspace, index) => ({
          key: safeSlug(String(workspace.sharedKey ?? workspace.id ?? index + 1)),
          name: String(workspace.sharedKey ?? workspace.id ?? `workspace-${index + 1}`),
          sourceType: nullableString(workspace.sourceType),
          repoUrl: nullableString(workspace.repoUrl),
          repoRef: null,
          defaultRef: nullableString(workspace.defaultRef),
          visibility: nullableString(workspace.visibility),
          setupCommand: nullableString(workspace.setupCommand),
          cleanupCommand: nullableString(workspace.cleanupCommand),
          metadata: asNullableObject(workspace.providerMeta),
          isPrimary: Boolean(workspace.isPrimary),
        }))
        .sort((a, b) => a.key.localeCompare(b.key));

      return {
        slug,
        name: String(project.name ?? slug),
        path: `projects/${slug}/PROJECT`,
        description: nullableString(project.description),
        ownerAgentSlug: null,
        leadAgentSlug: project.leadAgentId
          ? agentSlugById.get(String(project.leadAgentId)) ?? safeSlug(String(project.leadAgentId))
          : null,
        targetDate: nullableString(project.targetDate),
        color: nullableString(project.color),
        status: nullableString(project.status),
        env: asNullableObject(project.envBindings),
        executionWorkspacePolicy: asNullableObject(project.workspacePolicy),
        workspaces,
        metadata: null,
      };
    })
    .sort((a, b) => a.slug.localeCompare(b.slug));

  const routinesByIssueId = new Map<string, Row>();
  for (const routine of packageData.entities.routines) {
    if (!routine.parentIssueId) continue;
    routinesByIssueId.set(String(routine.parentIssueId), routine);
  }
  const triggersByRoutineId = new Map<string, Row[]>();
  for (const trigger of packageData.entities.routineTriggers) {
    const routineId = String(trigger.routineId ?? "");
    const list = triggersByRoutineId.get(routineId) ?? [];
    list.push(trigger);
    triggersByRoutineId.set(routineId, list);
  }

  const issues = packageData.entities.issues
    .map((issue) => {
      const slugBase = issue.identifier ? String(issue.identifier).toLowerCase() : String(issue.title ?? issue.id);
      const slug = safeSlug(slugBase);
      const routine = routinesByIssueId.get(String(issue.id));
      const routineTriggers = routine
        ? (triggersByRoutineId.get(String(routine.id)) ?? []).map((trigger) => ({
            kind: String(trigger.type ?? "schedule"),
            label: null,
            enabled: false,
            cronExpression: nullableString(trigger.cronExpression),
            timezone: nullableString(trigger.timezone),
            signingMode: nullableString(trigger.signingMode),
            replayWindowSec: null,
          }))
        : [];

      return {
        slug,
        identifier: nullableString(issue.identifier),
        title: String(issue.title ?? slug),
        path: `tasks/${slug}/TASK`,
        projectSlug: issue.projectId ? projectSlugById.get(String(issue.projectId)) ?? safeSlug(String(issue.projectId)) : null,
        projectWorkspaceKey: issue.projectWorkspaceId
          ? workspaceKeyById.get(String(issue.projectWorkspaceId)) ?? safeSlug(String(issue.projectWorkspaceId))
          : null,
        assigneeAgentSlug: issue.agentAssigneeId
          ? agentSlugById.get(String(issue.agentAssigneeId)) ?? safeSlug(String(issue.agentAssigneeId))
          : null,
        description: nullableString(issue.description),
        recurring: Boolean(routine),
        routine: routine
          ? {
              concurrencyPolicy: nullableString(routine.concurrencyPolicy),
              catchUpPolicy: nullableString(routine.catchUpPolicy),
              variables: Array.isArray(routine.variables) ? routine.variables : [],
              triggers: routineTriggers,
            }
          : null,
        legacyRecurrence: null,
        status: nullableString(issue.status),
        priority: nullableString(issue.priority),
        labelIds: [],
        billingCode: nullableString(issue.billingCode),
        executionWorkspaceSettings: null,
        assigneeAdapterOverrides: asNullableObject(issue.assigneeRuntimeOverrides),
        metadata: null,
      };
    })
    .sort((a, b) => a.slug.localeCompare(b.slug));

  const skills = packageData.entities.skills
    .map((skill) => {
      const slug = safeSlug(String(skill.slug ?? skill.key ?? skill.name ?? skill.id));
      return {
        key: String(skill.key ?? slug),
        slug,
        name: String(skill.name ?? slug),
        path: `skills/${slug}/SKILL`,
        description: nullableString(skill.description),
        sourceType: String(skill.sourceType ?? "manual"),
        sourceLocator: nullableString(skill.sourceLocator),
        sourceRef: nullableString(skill.sourceRef),
        trustLevel: nullableString(skill.trustLevel),
        compatibility: nullableString(skill.compatibility),
        metadata: asNullableObject(skill.metadata),
        fileInventory: normalizeSkillInventory(skill.fileInventory, `skills/${slug}/SKILL.md`),
      };
    })
    .sort((a, b) => a.slug.localeCompare(b.slug));

  const manifest: CompanyPortabilityManifest = {
    schemaVersion: 1,
    generatedAt: packageData.exportedAt,
    source: {
      companyId: packageData.source.companyId,
      companyName: packageData.source.companyName,
    },
    includes: include,
    company: {
      path: "COMPANY",
      name: String(packageData.entities.company.name ?? packageData.source.companyName),
      description: nullableString(packageData.entities.company.description),
      brandColor: nullableString(packageData.entities.company.brandColor),
      logoPath: null,
      requireBoardApprovalForNewAgents: Boolean(packageData.entities.company.requireBoardApprovalForNewAgents),
      feedbackDataSharingEnabled: Boolean(packageData.entities.company.feedbackDataSharingEnabled),
      feedbackDataSharingConsentAt: null,
      feedbackDataSharingConsentByUserId: null,
      feedbackDataSharingTermsVersion: null,
    },
    sidebar: {
      agents: agents.map((agent) => agent.slug),
      projects: projects.map((project) => project.slug),
    },
    agents,
    skills,
    projects,
    issues,
    envInputs: [],
  };

  const files: Record<string, CompanyPortabilityFileEntry> = {
    "COMPANY.md": renderCompanyMarkdown(manifest),
    [PAPERCLIP_EXTENSION_PATH]: renderPaperclipYaml(manifest, packageData),
    "README.md": renderReadme(manifest),
  };

  for (const agent of manifest.agents) {
    files[`${agent.path}.md`] = renderAgentMarkdown(agent);
  }
  for (const project of manifest.projects) {
    files[`${project.path}.md`] = renderProjectMarkdown(project);
  }
  for (const issue of manifest.issues) {
    files[`${issue.path}.md`] = renderIssueMarkdown(issue);
  }
  for (const skill of manifest.skills) {
    files[`${skill.path}.md`] = renderSkillMarkdown(skill);
  }

  return { manifest, files };
}

function parseBundleFromSource(
  source: CompanyPortabilityPreviewRequest["source"],
  options: {
    include: CompanyPortabilityInclude;
    selectedAgentSlugs: Set<string>;
    selectedFiles: Set<string> | null;
    nameOverrides?: Record<string, string>;
    agentNames?: ReadonlyMap<string, string>;
    adapterOverrides?: Record<string, { adapterType: string; adapterConfig?: Record<string, unknown> }>;
  },
): ParsedPortableBundle {
  const parsedSource = parsePortableSource(source);
  const files = parsedSource.files;
  const warnings = [...parsedSource.warnings];
  const errors = [...parsedSource.errors];

  const companyFilePath = findCompanyFilePath(files);
  if (!companyFilePath) {
    errors.push("Company package is missing COMPANY.md");
    return {
      rootPath: parsedSource.rootPath ?? "company-package",
      files,
      manifest: emptyManifest(options.include),
      packageData: emptyPortablePackage(),
      companyFilePath: "COMPANY.md",
      warnings,
      errors,
    };
  }

  const companyText = fileEntryToText(files[companyFilePath]);
  if (companyText == null) {
    errors.push("COMPANY.md must be a text file.");
    return {
      rootPath: parsedSource.rootPath ?? "company-package",
      files,
      manifest: emptyManifest(options.include),
      packageData: emptyPortablePackage(),
      companyFilePath,
      warnings,
      errors,
    };
  }

  const companyDoc = parseFrontmatter(companyText);
  const companyName = normalizeString(companyDoc.frontmatter.name)
    ?? normalizeString(companyDoc.frontmatter.company)
    ?? "Imported Company";

  const extensionPath = findExtensionPath(files);
  const extensionText = extensionPath ? fileEntryToText(files[extensionPath]) : null;
  const extension = extensionText ? parsePaperclipYaml(extensionText) : { fidelityMap: null, routineMap: {} };
  if (extensionText == null && extensionPath) {
    warnings.push("Ignored non-text .paperclip.yaml extension file.");
  }

  const rawAgents = parseManifestFiles(files, /^agents\/([^/]+)\/AGENT\.md$/i)
    .map(({ slug, path, doc }) => ({
      slug,
      name: normalizeString(doc.frontmatter.name) ?? humanizeSlug(slug),
      path: path.replace(/\.md$/i, ""),
      skills: normalizeStringArray(doc.frontmatter.skills),
      role: normalizeString(doc.frontmatter.role) ?? "general",
      title: normalizeNullableString(doc.frontmatter.title),
      icon: normalizeNullableString(doc.frontmatter.icon),
      capabilities: normalizeNullableString(doc.frontmatter.capabilities),
      reportsToSlug: normalizeNullableString(doc.frontmatter.reportsTo),
      adapterType: normalizeString(doc.frontmatter.adapterType) ?? "claude_local",
      adapterConfig: parseJsonValue(doc.frontmatter.adapterConfig, {}) as Record<string, unknown>,
      runtimeConfig: parseJsonValue(doc.frontmatter.runtimeConfig, {}) as Record<string, unknown>,
      permissions: parseJsonValue(doc.frontmatter.permissions, {}) as Record<string, unknown>,
      budgetMonthlyCents: Number(normalizeString(doc.frontmatter.budgetMonthlyCents) ?? "0"),
      metadata: asNullableObject(parseJsonValue(doc.frontmatter.metadata, null)),
    }))
    .sort((a, b) => a.slug.localeCompare(b.slug));

  const selectedAgents = options.selectedAgentSlugs.size > 0
    ? rawAgents.filter((agent) => options.selectedAgentSlugs.has(agent.slug))
    : rawAgents;

  const rawProjects = parseManifestFiles(files, /^projects\/([^/]+)\/PROJECT\.md$/i)
    .map(({ slug, path, doc }) => ({
      slug,
      name: normalizeString(doc.frontmatter.name) ?? humanizeSlug(slug),
      path: path.replace(/\.md$/i, ""),
      description: normalizeNullableString(doc.frontmatter.description),
      ownerAgentSlug: normalizeNullableString(doc.frontmatter.ownerAgent),
      leadAgentSlug: normalizeNullableString(doc.frontmatter.leadAgent),
      targetDate: normalizeNullableString(doc.frontmatter.targetDate),
      color: normalizeNullableString(doc.frontmatter.color),
      status: normalizeNullableString(doc.frontmatter.status),
      env: asNullableObject(parseJsonValue(doc.frontmatter.env, null)),
      executionWorkspacePolicy: asNullableObject(parseJsonValue(doc.frontmatter.executionWorkspacePolicy, null)),
      workspaces: parseWorkspaceList(doc.frontmatter.workspaces),
      metadata: asNullableObject(parseJsonValue(doc.frontmatter.metadata, null)),
    }))
    .sort((a, b) => a.slug.localeCompare(b.slug));

  const rawIssues = parseManifestFiles(files, /^tasks\/([^/]+)\/TASK\.md$/i)
    .map(({ slug, path, doc }) => ({
      slug,
      identifier: normalizeNullableString(doc.frontmatter.identifier),
      title: normalizeString(doc.frontmatter.title) ?? humanizeSlug(slug),
      path: path.replace(/\.md$/i, ""),
      projectSlug: normalizeNullableString(doc.frontmatter.project),
      projectWorkspaceKey: normalizeNullableString(doc.frontmatter.projectWorkspace),
      assigneeAgentSlug: normalizeNullableString(doc.frontmatter.assignee),
      description: normalizeNullableString(doc.frontmatter.description) ?? (doc.body.trim().length > 0 ? doc.body.trim() : null),
      recurring: normalizeBoolean(doc.frontmatter.recurring) ?? false,
      routine: parseRoutineFrontmatter(doc.frontmatter, extension.routineMap[slug] ?? null),
      legacyRecurrence: null,
      status: normalizeNullableString(doc.frontmatter.status),
      priority: normalizeNullableString(doc.frontmatter.priority),
      labelIds: normalizeStringArray(doc.frontmatter.labels),
      billingCode: normalizeNullableString(doc.frontmatter.billingCode),
      executionWorkspaceSettings: asNullableObject(parseJsonValue(doc.frontmatter.executionWorkspaceSettings, null)),
      assigneeAdapterOverrides: asNullableObject(parseJsonValue(doc.frontmatter.assigneeAdapterOverrides, null)),
      metadata: asNullableObject(parseJsonValue(doc.frontmatter.metadata, null)),
    }))
    .sort((a, b) => a.slug.localeCompare(b.slug));

  const rawSkills = parseManifestFiles(files, /^skills\/([^/]+)\/SKILL\.md$/i)
    .map(({ slug, path, doc }) => ({
      key: normalizeString(doc.frontmatter.key) ?? slug,
      slug,
      name: normalizeString(doc.frontmatter.name) ?? humanizeSlug(slug),
      path: path.replace(/\.md$/i, ""),
      description: normalizeNullableString(doc.frontmatter.description),
      sourceType: normalizeString(doc.frontmatter.sourceType) ?? "manual",
      sourceLocator: normalizeNullableString(doc.frontmatter.sourceLocator),
      sourceRef: normalizeNullableString(doc.frontmatter.sourceRef),
      trustLevel: normalizeNullableString(doc.frontmatter.trustLevel),
      compatibility: normalizeNullableString(doc.frontmatter.compatibility),
      metadata: asNullableObject(parseJsonValue(doc.frontmatter.metadata, null)),
      fileInventory: [
        {
          path,
          kind: "skill",
        },
      ],
      markdown: doc.body,
    }))
    .sort((a, b) => a.slug.localeCompare(b.slug));

  const include = options.include;
  const selectedFileSet = options.selectedFiles;
  const isSelected = (path: string) => selectedFileSet === null || selectedFileSet.has(path);

  const includeCompany = include.company && isSelected(companyFilePath);
  const includeAgents = include.agents;
  const includeProjects = include.projects;
  const includeIssues = include.issues;
  const includeSkills = include.skills;

  const agents = includeAgents
    ? selectedAgents.filter((agent) => isSelected(`${agent.path}.md`))
    : [];
  const projects = includeProjects
    ? rawProjects.filter((project) => isSelected(`${project.path}.md`))
    : [];
  const issues = includeIssues
    ? rawIssues.filter((issue) => isSelected(`${issue.path}.md`))
    : [];
  const skills = includeSkills
    ? rawSkills.filter((skill) => isSelected(`${skill.path}.md`))
    : [];

  const agentIdBySlug = new Map<string, string>();
  const projectIdBySlug = new Map<string, string>();
  const issueIdBySlug = new Map<string, string>();

  const fidelityIds = asObject(extension.fidelityMap?.ids);
  const agentIds = asObject(fidelityIds.agents);
  const projectIds = asObject(fidelityIds.projects);
  const issueIds = asObject(fidelityIds.issues);
  const routineIds = asObject(fidelityIds.routines);
  const skillIds = asObject(fidelityIds.skills);

  const packageAgents = agents.map((agent) => {
    const id = normalizeString(agentIds[agent.slug]) ?? stablePortableId("agent", agent.slug);
    agentIdBySlug.set(agent.slug, id);
    const adapterOverride = options.adapterOverrides?.[agent.slug];
    const adapterType = normalizeString(adapterOverride?.adapterType) ?? agent.adapterType;
    const adapterConfig = adapterOverride?.adapterConfig ?? agent.adapterConfig;
    return {
      id,
      name: options.agentNames?.get(agent.slug) ?? options.nameOverrides?.[agent.slug] ?? agent.name,
      urlKey: agent.slug,
      role: agent.role,
      title: agent.title,
      icon: agent.icon,
      status: "active",
      reportsTo: agent.reportsToSlug ? stablePortableId("agent", agent.reportsToSlug) : null,
      capabilities: [],
      adapterType,
      runtimeType: adapterType,
      runtimeConfig: adapterConfig,
      permissions: agent.permissions,
      metadata: agent.metadata ?? {},
      budgetMonthlyCents: Number.isFinite(agent.budgetMonthlyCents) ? agent.budgetMonthlyCents : 0,
      createdAt: null,
      updatedAt: null,
    };
  });

  const packageProjects = projects.map((project) => {
    const id = normalizeString(projectIds[project.slug]) ?? stablePortableId("project", project.slug);
    projectIdBySlug.set(project.slug, id);
    return {
      id,
      urlKey: project.slug,
      name: options.nameOverrides?.[project.slug] ?? project.name,
      description: project.description,
      status: project.status ?? "backlog",
      leadAgentId: project.leadAgentSlug ? agentIdBySlug.get(project.leadAgentSlug) ?? stablePortableId("agent", project.leadAgentSlug) : null,
      targetDate: project.targetDate,
      color: project.color,
      envBindings: project.env ?? {},
      workspacePolicy: project.executionWorkspacePolicy,
      codebaseSummary: null,
      primaryWorkspaceId: null,
      createdAt: null,
      updatedAt: null,
    };
  });

  const packageIssues = issues.map((issue) => {
    const id = normalizeString(issueIds[issue.slug]) ?? stablePortableId("issue", issue.slug);
    issueIdBySlug.set(issue.slug, id);
    return {
      id,
      projectId: issue.projectSlug ? projectIdBySlug.get(issue.projectSlug) ?? stablePortableId("project", issue.projectSlug) : null,
      projectWorkspaceId: null,
      goalId: null,
      parentId: null,
      ancestors: [],
      title: issue.title,
      description: issue.description,
      status: issue.status ?? "backlog",
      priority: issue.priority ?? "medium",
      agentAssigneeId: issue.assigneeAgentSlug
        ? agentIdBySlug.get(issue.assigneeAgentSlug) ?? stablePortableId("agent", issue.assigneeAgentSlug)
        : null,
      issueNumber: 0,
      identifier: issue.identifier,
      originKind: "manual",
      originId: null,
      requestDepth: 0,
      billingCode: issue.billingCode,
      assigneeRuntimeOverrides: issue.assigneeAdapterOverrides ?? {},
      executionPolicy: null,
      createdAt: null,
      updatedAt: null,
    };
  });

  const packageRoutines: Row[] = [];
  const packageRoutineTriggers: Row[] = [];
  for (const issue of issues) {
    if (!issue.recurring && !issue.routine) continue;
    const issueId = issueIdBySlug.get(issue.slug) ?? stablePortableId("issue", issue.slug);
    const routineId = normalizeString(routineIds[issue.slug]) ?? stablePortableId("routine", issue.slug);

    packageRoutines.push({
      id: routineId,
      projectId: issue.projectSlug
        ? projectIdBySlug.get(issue.projectSlug) ?? stablePortableId("project", issue.projectSlug)
        : null,
      goalId: null,
      parentIssueId: issueId,
      title: issue.title,
      description: issue.description,
      assigneeId: issue.assigneeAgentSlug
        ? agentIdBySlug.get(issue.assigneeAgentSlug) ?? stablePortableId("agent", issue.assigneeAgentSlug)
        : null,
      priority: issue.priority ?? "medium",
      status: "active",
      concurrencyPolicy: issue.routine?.concurrencyPolicy ?? "coalesce_if_active",
      catchUpPolicy: issue.routine?.catchUpPolicy ?? "skip_missed",
      variables: issue.routine?.variables ?? [],
      createdAt: null,
      updatedAt: null,
    });

    const triggers = issue.routine?.triggers ?? [];
    for (const trigger of triggers) {
      packageRoutineTriggers.push({
        id: stablePortableId("routine-trigger", `${issue.slug}-${trigger.kind}-${trigger.cronExpression ?? "manual"}`),
        routineId,
        type: trigger.kind || "schedule",
        cronExpression: trigger.cronExpression,
        timezone: trigger.timezone ?? "UTC",
        publicTriggerId: null,
        signingMode: trigger.signingMode ?? "none",
        signingSecret: null,
        createdAt: null,
        updatedAt: null,
      });
    }
  }

  const packageSkills = skills.map((skill) => ({
    id: normalizeString(skillIds[skill.slug]) ?? stablePortableId("skill", skill.slug),
    key: skill.key,
    slug: skill.slug,
    name: skill.name,
    description: skill.description,
    markdown: skill.markdown,
    sourceType: skill.sourceType,
    sourceLocator: skill.sourceLocator,
    sourceRef: skill.sourceRef,
    trustLevel: skill.trustLevel,
    compatibility: skill.compatibility,
    fileInventory: skill.fileInventory,
    metadata: skill.metadata,
    endpointUrl: null,
    endpointMethod: "POST",
    version: skill.sourceRef,
    active: true,
  }));

  const manifest: CompanyPortabilityManifest = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    source: {
      companyId: normalizeString(asObject(extension.fidelityMap?.ids).company)
        ?? stablePortableId("company", safeSlug(companyName)),
      companyName,
    },
    includes: include,
    company: {
      path: companyFilePath.replace(/\.md$/i, ""),
      name: companyName,
      description: normalizeNullableString(companyDoc.frontmatter.description),
      brandColor: normalizeNullableString(companyDoc.frontmatter.brandColor),
      logoPath: null,
      requireBoardApprovalForNewAgents: normalizeBoolean(companyDoc.frontmatter.requireBoardApprovalForNewAgents) ?? false,
      feedbackDataSharingEnabled: normalizeBoolean(companyDoc.frontmatter.feedbackDataSharingEnabled) ?? false,
      feedbackDataSharingConsentAt: null,
      feedbackDataSharingConsentByUserId: null,
      feedbackDataSharingTermsVersion: null,
    },
    sidebar: {
      agents: agents.map((agent) => agent.slug),
      projects: projects.map((project) => project.slug),
    },
    agents,
    skills,
    projects,
    issues,
    envInputs: [],
  };

  const companyId = includeCompany
    ? normalizeString(asObject(extension.fidelityMap?.ids).company) ?? stablePortableId("company", safeSlug(companyName))
    : stablePortableId("company", safeSlug(companyName));

    const packageData: PortabilityPackage = {
    packageType: "paperclip.company.portability",
    packageVersion: 1,
    exportedAt: manifest.generatedAt,
    source: {
      companyId,
      companyName,
      issuePrefix: normalizeString(companyDoc.frontmatter.issuePrefix)
        ?? normalizeString(companyDoc.frontmatter.prefix)
        ?? generateIssuePrefix(companyName),
    },
    includes: toLegacyInclude(include),
    warnings: [],
    counts: {
      companies: includeCompany ? 1 : 0,
      agents: packageAgents.length,
      goals: 0,
      projects: packageProjects.length,
      projectWorkspaces: 0,
      issues: packageIssues.length,
      routines: packageRoutines.length,
      routineTriggers: packageRoutineTriggers.length,
      skills: packageSkills.length,
      secrets: 0,
    },
    entities: {
      company: {
        id: companyId,
        name: includeCompany ? companyName : "Imported Company",
        description: includeCompany ? normalizeNullableString(companyDoc.frontmatter.description) : null,
        status: "active",
        issuePrefix: normalizeString(companyDoc.frontmatter.issuePrefix) ?? generateIssuePrefix(companyName),
        issueCounter: 0,
        brandColor: includeCompany ? normalizeNullableString(companyDoc.frontmatter.brandColor) : null,
        logoAssetId: null,
        budgetMonthlyCents: 0,
        spentMonthlyCents: 0,
        requireBoardApprovalForNewAgents:
          includeCompany && (normalizeBoolean(companyDoc.frontmatter.requireBoardApprovalForNewAgents) ?? false),
        feedbackDataSharingEnabled:
          includeCompany && (normalizeBoolean(companyDoc.frontmatter.feedbackDataSharingEnabled) ?? false),
        createdAt: null,
        updatedAt: null,
      },
      agents: packageAgents,
      goals: [],
      projects: packageProjects,
      projectWorkspaces: [],
      issues: packageIssues,
      routines: packageRoutines,
      routineTriggers: packageRoutineTriggers,
      skills: packageSkills,
      secrets: [],
    },
    fidelityMap: {
      ids: {
        agents: packageAgents.map((agent) => String(agent.id)),
        goals: [],
        projects: packageProjects.map((project) => String(project.id)),
        projectWorkspaces: [],
        issues: packageIssues.map((issue) => String(issue.id)),
        routines: packageRoutines.map((routine) => String(routine.id)),
        routineTriggers: packageRoutineTriggers.map((trigger) => String(trigger.id)),
        skills: packageSkills.map((skill) => String(skill.id)),
        secrets: [],
      },
      relationships: {
        agentReportsTo: packageAgents
          .filter((agent) => normalizeString(agent.reportsTo))
          .map((agent) => `${agent.id}->${agent.reportsTo}`),
        projectLeadAgent: packageProjects
          .filter((project) => normalizeString(project.leadAgentId))
          .map((project) => `${project.id}->${project.leadAgentId}`),
        issueProject: packageIssues
          .filter((issue) => normalizeString(issue.projectId))
          .map((issue) => `${issue.id}->${issue.projectId}`),
        routineAssignee: packageRoutines
          .filter((routine) => normalizeString(routine.assigneeId))
          .map((routine) => `${routine.id}->${routine.assigneeId}`),
      },
    },
  };

  return {
    rootPath: parsedSource.rootPath ?? safeSlug(companyName),
    files,
    manifest,
    packageData,
    companyFilePath,
    warnings,
    errors,
  };
}

function parsePortableSource(source: CompanyPortabilityPreviewRequest["source"]): ParsedPortableSource {
  if (source.type === "github") {
    return {
      rootPath: null,
      files: {},
      warnings: [],
      errors: ["GitHub package import is not supported in this build; use a local zip export."],
    };
  }

  const files = normalizeInlineFiles(source.files, source.rootPath ?? null);
  const selectedRoot = source.rootPath ? safeRelativePath(source.rootPath) : inferRootFromCompanyFile(files);

  return {
    rootPath: selectedRoot,
    files,
    warnings: [],
    errors: [],
  };
}

function normalizeInlineFiles(
  files: Record<string, CompanyPortabilityFileEntry>,
  explicitRoot: string | null,
): Record<string, CompanyPortabilityFileEntry> {
  const out: Record<string, CompanyPortabilityFileEntry> = {};
  const root = explicitRoot ? safeRelativePath(explicitRoot) : inferRootFromCompanyFile(files);

  for (const [path, value] of Object.entries(files)) {
    const safePath = safeRelativePath(path);
    if (!safePath) continue;
    const normalized = root && safePath.startsWith(`${root}/`) ? safePath.slice(root.length + 1) : safePath;
    out[normalized] = value;
  }

  return sortObjectKeys(out);
}

function inferRootFromCompanyFile(files: Record<string, CompanyPortabilityFileEntry>): string | null {
  if (typeof files["COMPANY.md"] === "string") return null;
  const candidate = Object.keys(files).find((entry) => entry.endsWith("/COMPANY.md"));
  if (!candidate) return null;
  return candidate.slice(0, -"/COMPANY.md".length);
}

function findCompanyFilePath(files: Record<string, CompanyPortabilityFileEntry>): string | null {
  if (files["COMPANY.md"]) return "COMPANY.md";
  return Object.keys(files).find((entry) => entry.endsWith("/COMPANY.md")) ?? null;
}

function findExtensionPath(files: Record<string, CompanyPortabilityFileEntry>): string | null {
  if (files[PAPERCLIP_EXTENSION_PATH]) return PAPERCLIP_EXTENSION_PATH;
  return Object.keys(files).find((entry) => entry.endsWith(`/${PAPERCLIP_EXTENSION_PATH}`) || entry.endsWith("/.paperclip.yml")) ?? null;
}

function parseManifestFiles(
  files: Record<string, CompanyPortabilityFileEntry>,
  pattern: RegExp,
): Array<{ slug: string; path: string; doc: ParsedMarkdownDocument }> {
  const rows: Array<{ slug: string; path: string; doc: ParsedMarkdownDocument }> = [];
  for (const [path, entry] of Object.entries(files)) {
    const match = path.match(pattern);
    if (!match) continue;
    const text = fileEntryToText(entry);
    if (text == null) continue;
    rows.push({
      slug: safeSlug(match[1] ?? "item"),
      path,
      doc: parseFrontmatter(text),
    });
  }
  return rows;
}

type ParsedMarkdownDocument = {
  frontmatter: Record<string, unknown>;
  body: string;
};

function parseFrontmatter(content: string): ParsedMarkdownDocument {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return { frontmatter: {}, body: content.trim() };
  }

  const frontmatter: Record<string, unknown> = {};
  const lines = match[1].split(/\r?\n/);
  let currentKey: string | null = null;
  let listItems: string[] = [];

  const flushList = () => {
    if (!currentKey) return;
    frontmatter[currentKey] = [...listItems];
    currentKey = null;
    listItems = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (currentKey && trimmed.startsWith("- ")) {
      listItems.push(unquote(trimmed.slice(2).trim()));
      continue;
    }

    if (currentKey) {
      flushList();
    }

    const kvMatch = trimmed.match(/^([a-zA-Z_][\w-]*)\s*:\s*(.*)$/);
    if (!kvMatch) continue;
    const key = kvMatch[1] as string;
    const value = kvMatch[2] as string;

    if (value === "") {
      currentKey = key;
      listItems = [];
      continue;
    }

    frontmatter[key] = parseScalar(unquote(value));
  }

  if (currentKey) {
    flushList();
  }

  return {
    frontmatter,
    body: match[2].trim(),
  };
}

function parseScalar(value: string): unknown {
  const trimmed = value.trim();
  if (trimmed === "null") return null;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function unquote(value: string): string {
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

function renderFrontmatter(frontmatter: Record<string, unknown>, body: string | null = null): string {
  const lines: string[] = ["---"];
  for (const [key, value] of Object.entries(frontmatter)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      lines.push(`${key}:`);
      for (const item of value) {
        lines.push(`  - ${yamlScalar(item)}`);
      }
      continue;
    }
    lines.push(`${key}: ${yamlScalar(value)}`);
  }
  lines.push("---");
  if (body && body.trim().length > 0) {
    lines.push("", body.trim());
  }
  return `${lines.join("\n")}\n`;
}

function yamlScalar(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (typeof value === "object") return JSON.stringify(value);
  const text = String(value);
  if (text.length === 0) return '""';
  if (/^[a-zA-Z0-9_.-]+$/.test(text)) return text;
  return JSON.stringify(text);
}

function renderCompanyMarkdown(manifest: CompanyPortabilityManifest): string {
  return renderFrontmatter(
    {
      schema: MARKDOWN_SCHEMA,
      name: manifest.company?.name ?? manifest.source?.companyName ?? "Company",
      description: manifest.company?.description ?? null,
      issuePrefix: manifest.source?.companyName ? generateIssuePrefix(manifest.source.companyName) : "PCP",
      brandColor: manifest.company?.brandColor ?? null,
      requireBoardApprovalForNewAgents: manifest.company?.requireBoardApprovalForNewAgents ?? false,
      feedbackDataSharingEnabled: manifest.company?.feedbackDataSharingEnabled ?? false,
    },
    manifest.company?.description ?? null,
  );
}

function renderAgentMarkdown(agent: CompanyPortabilityManifest["agents"][number]): string {
  return renderFrontmatter(
    {
      schema: MARKDOWN_SCHEMA,
      kind: "agent",
      slug: agent.slug,
      name: agent.name,
      role: agent.role,
      title: agent.title,
      icon: agent.icon,
      reportsTo: agent.reportsToSlug,
      adapterType: agent.adapterType,
      runtimeConfig: agent.runtimeConfig,
      adapterConfig: agent.adapterConfig,
      permissions: agent.permissions,
      skills: agent.skills,
      budgetMonthlyCents: agent.budgetMonthlyCents,
      metadata: agent.metadata,
    },
    null,
  );
}

function renderProjectMarkdown(project: CompanyPortabilityManifest["projects"][number]): string {
  return renderFrontmatter(
    {
      schema: MARKDOWN_SCHEMA,
      kind: "project",
      slug: project.slug,
      name: project.name,
      status: project.status,
      leadAgent: project.leadAgentSlug,
      targetDate: project.targetDate,
      color: project.color,
      description: project.description,
      executionWorkspacePolicy: project.executionWorkspacePolicy,
      workspaces: project.workspaces,
      metadata: project.metadata,
    },
    project.description,
  );
}

function renderIssueMarkdown(issue: CompanyPortabilityManifest["issues"][number]): string {
  return renderFrontmatter(
    {
      schema: MARKDOWN_SCHEMA,
      kind: "task",
      slug: issue.slug,
      identifier: issue.identifier,
      title: issue.title,
      project: issue.projectSlug,
      assignee: issue.assigneeAgentSlug,
      status: issue.status,
      priority: issue.priority,
      recurring: issue.recurring,
      billingCode: issue.billingCode,
      labels: issue.labelIds,
      routineConcurrencyPolicy: issue.routine?.concurrencyPolicy ?? null,
      routineCatchUpPolicy: issue.routine?.catchUpPolicy ?? null,
      routineTriggers: issue.routine?.triggers ?? [],
      assigneeAdapterOverrides: issue.assigneeAdapterOverrides,
      metadata: issue.metadata,
      description: issue.description,
    },
    issue.description,
  );
}

function renderSkillMarkdown(skill: CompanyPortabilityManifest["skills"][number]): string {
  return renderFrontmatter(
    {
      schema: MARKDOWN_SCHEMA,
      kind: "skill",
      slug: skill.slug,
      key: skill.key,
      name: skill.name,
      sourceType: skill.sourceType,
      sourceLocator: skill.sourceLocator,
      sourceRef: skill.sourceRef,
      trustLevel: skill.trustLevel,
      compatibility: skill.compatibility,
      description: skill.description,
      metadata: skill.metadata,
    },
    null,
  );
}

function renderReadme(manifest: CompanyPortabilityManifest): string {
  const companyName = manifest.company?.name ?? manifest.source?.companyName ?? "Company";
  const lines = [
    `# ${companyName} Portability Package`,
    "",
    "This package is markdown-first and can be reviewed safely before import.",
    "",
    "## Contents",
    `- Agents: ${manifest.agents.length}`,
    `- Projects: ${manifest.projects.length}`,
    `- Tasks: ${manifest.issues.length}`,
    `- Skills: ${manifest.skills.length}`,
    "",
    "Root files:",
    "- COMPANY.md",
    "- .paperclip.yaml",
  ];
  return `${lines.join("\n")}\n`;
}

function renderPaperclipYaml(manifest: CompanyPortabilityManifest, packageData: PortabilityPackage): string {
  const fidelity = {
    ids: {
      company: packageData.entities.company.id,
      agents: Object.fromEntries(packageData.entities.agents.map((agent) => [safeSlug(String(agent.urlKey ?? agent.id)), String(agent.id)])),
      projects: Object.fromEntries(packageData.entities.projects.map((project) => [safeSlug(String(project.urlKey ?? project.id)), String(project.id)])),
      issues: Object.fromEntries(
        packageData.entities.issues.map((issue) => [
          safeSlug(String(issue.identifier ?? issue.title ?? issue.id).toLowerCase()),
          String(issue.id),
        ]),
      ),
      routines: Object.fromEntries(
        packageData.entities.routines.map((routine) => {
          const issue = packageData.entities.issues.find((candidate) => String(candidate.id) === String(routine.parentIssueId));
          const key = issue
            ? safeSlug(String(issue.identifier ?? issue.title ?? issue.id).toLowerCase())
            : safeSlug(String(routine.title ?? routine.id));
          return [key, String(routine.id)];
        }),
      ),
      skills: Object.fromEntries(packageData.entities.skills.map((skill) => [safeSlug(String(skill.slug ?? skill.key ?? skill.id)), String(skill.id)])),
    },
    relationships: packageData.fidelityMap.relationships,
  };

  const routineMap = buildRoutineMap(manifest.issues);
  const fidelityMapJson = Buffer.from(JSON.stringify(fidelity), "utf8").toString("base64");
  const routineMapJson = Buffer.from(JSON.stringify(routineMap), "utf8").toString("base64");

  const lines: string[] = [
    `schema: ${yamlScalar(PAPERCLIP_SCHEMA)}`,
    `generatedAt: ${yamlScalar(manifest.generatedAt)}`,
    `sourceCompanyId: ${yamlScalar(manifest.source?.companyId ?? "")}`,
    `sourceCompanyName: ${yamlScalar(manifest.source?.companyName ?? "")}`,
    "agents:",
  ];

  for (const agent of manifest.agents) {
    lines.push(`  ${agent.slug}:`);
    lines.push(`    path: ${yamlScalar(`${agent.path}.md`)}`);
  }

  lines.push("projects:");
  for (const project of manifest.projects) {
    lines.push(`  ${project.slug}:`);
    lines.push(`    path: ${yamlScalar(`${project.path}.md`)}`);
  }

  lines.push("tasks:");
  for (const issue of manifest.issues) {
    lines.push(`  ${issue.slug}:`);
    lines.push(`    path: ${yamlScalar(`${issue.path}.md`)}`);
  }

  lines.push("routines:");
  for (const issue of manifest.issues.filter((item) => item.recurring || item.routine)) {
    lines.push(`  ${issue.slug}:`);
    lines.push(`    recurring: true`);
  }

  lines.push("sidebar:");
  lines.push("  agents:");
  for (const slug of manifest.sidebar?.agents ?? []) {
    lines.push(`    - ${yamlScalar(slug)}`);
  }
  lines.push("  projects:");
  for (const slug of manifest.sidebar?.projects ?? []) {
    lines.push(`    - ${yamlScalar(slug)}`);
  }

  lines.push(`fidelityMapJson: ${yamlScalar(fidelityMapJson)}`);
  lines.push(`routineMapJson: ${yamlScalar(routineMapJson)}`);

  return `${lines.join("\n")}\n`;
}

function parsePaperclipYaml(content: string): {
  fidelityMap: { ids: Record<string, unknown>; relationships: Record<string, unknown> } | null;
  routineMap: Record<string, unknown>;
} {
  const fidelityEncoded = content.match(/^fidelityMapJson:\s*(.+)$/m)?.[1] ?? null;
  const routineEncoded = content.match(/^routineMapJson:\s*(.+)$/m)?.[1] ?? null;

  const fidelityMap = decodeJsonBase64(fidelityEncoded);
  const routineMap = decodeJsonBase64(routineEncoded);

  return {
    fidelityMap: fidelityMap && typeof fidelityMap === "object"
      ? {
          ids: asObject((fidelityMap as Row).ids),
          relationships: asObject((fidelityMap as Row).relationships),
        }
      : null,
    routineMap: routineMap && typeof routineMap === "object" ? asObject(routineMap) : {},
  };
}

function decodeJsonBase64(encoded: string | null): unknown {
  if (!encoded) return null;
  const text = unquote(encoded.trim());
  if (!text) return null;
  try {
    const decoded = Buffer.from(text, "base64").toString("utf8");
    return JSON.parse(decoded);
  } catch {
    return null;
  }
}

function buildRoutineMap(issues: CompanyPortabilityManifest["issues"]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const issue of issues) {
    if (!issue.recurring && !issue.routine) continue;
    out[issue.slug] = {
      concurrencyPolicy: issue.routine?.concurrencyPolicy ?? "coalesce_if_active",
      catchUpPolicy: issue.routine?.catchUpPolicy ?? "skip_missed",
      variables: issue.routine?.variables ?? [],
      triggers: issue.routine?.triggers ?? [],
    };
  }
  return out;
}

function parseRoutineFrontmatter(
  frontmatter: Record<string, unknown>,
  routineOverride: unknown,
): CompanyPortabilityManifest["issues"][number]["routine"] {
  const override = asObject(routineOverride);
  const frontmatterTriggers = parseJsonValue(frontmatter.routineTriggers, []);
  const parsedFrontmatterTriggers = Array.isArray(frontmatterTriggers)
    ? frontmatterTriggers
      .map((trigger) => typeof trigger === "string" ? parseJsonValue(trigger, trigger) : trigger)
      .filter((trigger) => trigger != null)
    : [];
  const triggersRaw = parsedFrontmatterTriggers.length > 0
    ? parsedFrontmatterTriggers
    : Array.isArray(override.triggers)
      ? override.triggers
      : [];

  const triggers = triggersRaw
    .map((trigger) => asObject(trigger))
    .filter((trigger) => Object.keys(trigger).length > 0)
    .map((trigger) => ({
      kind: normalizeString(trigger.kind) ?? normalizeString(trigger.type) ?? "schedule",
      label: normalizeNullableString(trigger.label),
      enabled: normalizeBoolean(trigger.enabled) ?? false,
      cronExpression: normalizeNullableString(trigger.cronExpression) ?? normalizeNullableString(trigger.cron),
      timezone: normalizeNullableString(trigger.timezone) ?? "UTC",
      signingMode: normalizeNullableString(trigger.signingMode) ?? "none",
      replayWindowSec: normalizeNumber(trigger.replayWindowSec),
    }));

  const concurrencyPolicy = normalizeNullableString(frontmatter.routineConcurrencyPolicy)
    ?? normalizeNullableString(override.concurrencyPolicy)
    ?? null;
  const catchUpPolicy = normalizeNullableString(frontmatter.routineCatchUpPolicy)
    ?? normalizeNullableString(override.catchUpPolicy)
    ?? null;

  if (!concurrencyPolicy && !catchUpPolicy && triggers.length === 0 && !override.variables) {
    return null;
  }

  return {
    concurrencyPolicy,
    catchUpPolicy,
    variables: Array.isArray(override.variables) ? override.variables : [],
    triggers,
  };
}

function parseWorkspaceList(value: unknown): CompanyPortabilityManifest["projects"][number]["workspaces"] {
  const parsed = parseJsonValue(value, []);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .map((workspace) => asObject(workspace))
    .filter((workspace) => Object.keys(workspace).length > 0)
    .map((workspace, index) => ({
      key: safeSlug(normalizeString(workspace.key) ?? normalizeString(workspace.name) ?? `workspace-${index + 1}`),
      name: normalizeString(workspace.name) ?? `Workspace ${index + 1}`,
      sourceType: normalizeNullableString(workspace.sourceType),
      repoUrl: normalizeNullableString(workspace.repoUrl),
      repoRef: normalizeNullableString(workspace.repoRef),
      defaultRef: normalizeNullableString(workspace.defaultRef),
      visibility: normalizeNullableString(workspace.visibility),
      setupCommand: normalizeNullableString(workspace.setupCommand),
      cleanupCommand: normalizeNullableString(workspace.cleanupCommand),
      metadata: asNullableObject(parseJsonValue(workspace.metadata, null)),
      isPrimary: normalizeBoolean(workspace.isPrimary) ?? index === 0,
    }));
}

function parseJsonValue(value: unknown, fallback: unknown): unknown {
  if (value == null) return fallback;
  if (typeof value === "object") return value;
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  try {
    return JSON.parse(trimmed);
  } catch {
    return fallback;
  }
}

function fileEntryToText(entry: CompanyPortabilityFileEntry | undefined): string | null {
  if (entry == null) return null;
  if (typeof entry === "string") return entry;
  if (entry.encoding !== "base64" || typeof entry.data !== "string") return null;
  try {
    return Buffer.from(entry.data, "base64").toString("utf8");
  } catch {
    return null;
  }
}

function normalizeString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function normalizeNullableString(value: unknown): string | null {
  if (value === null) return null;
  return normalizeString(value);
}

function normalizeNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim())) return Number(value.trim());
  return null;
}

function normalizeBoolean(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value === "true") return true;
    if (value === "false") return false;
  }
  return null;
}

function normalizeStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => normalizeString(item))
      .filter((item): item is string => item != null);
  }
  if (typeof value === "string") {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asNullableObject(value: unknown): Record<string, unknown> | null {
  const obj = asObject(value);
  return Object.keys(obj).length > 0 ? obj : null;
}

function nullableString(value: unknown): string | null {
  return normalizeNullableString(value);
}

function normalizeInclude(include?: Partial<CompanyPortabilityInclude>): CompanyPortabilityInclude {
  return {
    ...DEFAULT_INCLUDE,
    ...(include ?? {}),
  };
}

function normalizeAgentSelection(selection: CompanyPortabilityPreviewRequest["agents"] | undefined): Set<string> {
  if (!selection || selection === "all") return new Set<string>();
  return new Set(selection.map((value) => safeSlug(value)));
}

function normalizeSelectedFiles(selectedFiles: string[] | undefined): Set<string> | null {
  if (!selectedFiles || selectedFiles.length === 0) return null;
  return new Set(selectedFiles.map((file) => safeRelativePath(file)).filter(Boolean) as string[]);
}

function toLegacyInclude(include: CompanyPortabilityInclude): LegacyInclude {
  return {
    agents: include.agents,
    goals: false,
    projects: include.projects,
    projectWorkspaces: include.projects,
    issues: include.issues,
    routines: include.issues,
    routineTriggers: include.issues,
    skills: include.skills,
    secrets: false,
  };
}

function normalizeCollisionStrategy(value: unknown): CollisionStrategy {
  return value === "skip" || value === "replace" || value === "rename" ? value : "rename";
}

function normalizeNameOverrides(value: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [slug, name] of Object.entries(value ?? {})) {
    const normalizedSlug = safeSlug(slug);
    const normalizedName = normalizeString(name);
    if (normalizedSlug && normalizedName) {
      out[normalizedSlug] = normalizedName;
    }
  }
  return out;
}

function resolveCompanyName(companyId: string): string | null {
  const db = getSqlite();
  const row = db.prepare("SELECT name FROM companies WHERE id = ?").get(companyId) as { name?: string } | undefined;
  return row?.name ?? null;
}

function classifyPortableFileKind(path: string): "company" | "agent" | "skill" | "project" | "issue" | "extension" | "readme" | "other" {
  const normalized = path.replace(/^\.\//, "");
  if (normalized === "COMPANY.md") return "company";
  if (normalized === "README.md") return "readme";
  if (normalized === ".paperclip.yaml" || normalized === ".paperclip.yml") return "extension";
  if (/^agents\/[^/]+\/AGENT\.md$/i.test(normalized)) return "agent";
  if (/^projects\/[^/]+\/PROJECT\.md$/i.test(normalized)) return "project";
  if (/^tasks\/[^/]+\/TASK\.md$/i.test(normalized)) return "issue";
  if (/^skills\/[^/]+\/SKILL\.md$/i.test(normalized)) return "skill";
  return "other";
}

function normalizeSkillInventory(value: unknown, fallbackPath: string): Array<{ path: string; kind: string }> {
  if (!Array.isArray(value)) {
    return [{ path: fallbackPath, kind: "skill" }];
  }
  const entries = value
    .map((entry) => asObject(entry))
    .map((entry) => ({
      path: normalizeString(entry.path) ?? fallbackPath,
      kind: normalizeString(entry.kind) ?? "skill",
    }));
  if (entries.length === 0) {
    return [{ path: fallbackPath, kind: "skill" }];
  }
  return entries;
}

function safeSlug(value: string): string {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return normalized || "item";
}

function humanizeSlug(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join(" ");
}

function safeRelativePath(value: string): string {
  const normalized = value.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+/g, "/").trim();
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length === 0 || parts.some((part) => part === "." || part === "..")) return "";
  return parts.join("/");
}

function dedupeStrings(values: string[]): string[] {
  return Array.from(new Set(values.filter((value) => value.trim().length > 0)));
}

function sortObjectKeys<T>(value: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.keys(value).sort((a, b) => a.localeCompare(b)).map((key) => [key, value[key]]));
}

function stablePortableId(kind: string, key: string): string {
  return `portable:${kind}:${safeSlug(key)}`;
}

function generateIssuePrefix(name: string): string {
  const cleaned = name.replace(/[^A-Za-z]/g, "").toUpperCase();
  if (cleaned.length >= 3) return cleaned.slice(0, 3);
  return (cleaned + "PCP").slice(0, 3);
}

function emptyManifest(include: CompanyPortabilityInclude): CompanyPortabilityManifest {
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    source: null,
    includes: include,
    company: null,
    sidebar: { agents: [], projects: [] },
    agents: [],
    skills: [],
    projects: [],
    issues: [],
    envInputs: [],
  };
}

function emptyPortablePackage(): PortabilityPackage {
  return {
    packageType: "paperclip.company.portability",
    packageVersion: 1,
    exportedAt: new Date().toISOString(),
    source: {
      companyId: randomUUID(),
      companyName: "Imported Company",
      issuePrefix: "IMP",
    },
    includes: toLegacyInclude(DEFAULT_INCLUDE),
    warnings: [],
    counts: {
      companies: 0,
      agents: 0,
      goals: 0,
      projects: 0,
      projectWorkspaces: 0,
      issues: 0,
      routines: 0,
      routineTriggers: 0,
      skills: 0,
      secrets: 0,
    },
    entities: {
      company: {
        id: randomUUID(),
        name: "Imported Company",
        description: null,
        status: "active",
        issuePrefix: "IMP",
        issueCounter: 0,
        brandColor: null,
        logoAssetId: null,
        budgetMonthlyCents: 0,
        spentMonthlyCents: 0,
        requireBoardApprovalForNewAgents: false,
        feedbackDataSharingEnabled: false,
        createdAt: null,
        updatedAt: null,
      },
      agents: [],
      goals: [],
      projects: [],
      projectWorkspaces: [],
      issues: [],
      routines: [],
      routineTriggers: [],
      skills: [],
      secrets: [],
    },
    fidelityMap: {
      ids: {},
      relationships: {},
    },
  };
}
