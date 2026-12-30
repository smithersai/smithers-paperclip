/**
 * Company portability service.
 *
 * Exports company-owned data as a JSON portability package and imports that
 * package with ID remapping. The package intentionally excludes runtime-only
 * state and secret values.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { nowEpoch } from "./helpers.js";

type Db = ReturnType<typeof getSqlite>;
type Row = Record<string, any>;
type EntityType =
  | "agents"
  | "goals"
  | "projects"
  | "projectWorkspaces"
  | "issues"
  | "routines"
  | "routineTriggers"
  | "skills"
  | "secrets";

export type CollisionStrategy = "rename" | "skip" | "replace";

export type PortabilityInclude = Partial<Record<EntityType, boolean>>;

export type PortabilityPackage = {
  packageType: "paperclip.company.portability";
  packageVersion: 1;
  exportedAt: string;
  source: {
    companyId: string;
    companyName: string;
    issuePrefix: string;
  };
  includes: Record<EntityType, boolean>;
  warnings: string[];
  counts: Record<string, number>;
  entities: {
    company: Row;
    agents: Row[];
    goals: Row[];
    projects: Row[];
    projectWorkspaces: Row[];
    issues: Row[];
    routines: Row[];
    routineTriggers: Row[];
    skills: Row[];
    secrets: Row[];
  };
  fidelityMap: {
    ids: Record<string, string[]>;
    relationships: Record<string, string[]>;
  };
};

type ImportInput = {
  package?: unknown;
  packageData?: unknown;
  packageJson?: unknown;
  data?: unknown;
  targetCompanyId?: string;
  target?: {
    companyId?: string;
    newCompanyName?: string;
  };
  newCompanyName?: string;
  collisionStrategy?: CollisionStrategy;
  include?: PortabilityInclude;
  enableImportedTimers?: boolean;
  actorId?: string | null;
};

type ImportPreview = {
  valid: boolean;
  errors: string[];
  warnings: string[];
  counts: Record<string, number>;
  entityCounts: Record<string, number>;
  collisions: Row[];
  collisionStrategy: CollisionStrategy;
  targetCompanyId: string | null;
  targetCompanyName: string | null;
};

type ImportApplyResult = ImportPreview & {
  company: {
    id: string | null;
    name: string | null;
    action: "created" | "merged" | "unchanged";
  };
  idMap: Record<string, Record<string, string>>;
  created: Record<string, number>;
  skipped: Record<string, number>;
  replaced: Record<string, number>;
  summary: string;
};

const REDACTED = "[REDACTED]";
const LOCAL_PATH_REDACTED = "[LOCAL_PATH_REDACTED]";

const DEFAULT_INCLUDE: Record<EntityType, boolean> = {
  agents: true,
  goals: true,
  projects: true,
  projectWorkspaces: true,
  issues: true,
  routines: true,
  routineTriggers: true,
  skills: true,
  secrets: true,
};

const EMPTY_COUNTS: Record<string, number> = {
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
};

export const portabilityService = {
  /** Export a company into a portable package. */
  exportCompany(companyId: string, options: { include?: PortabilityInclude } = {}): PortabilityPackage {
    const db = getSqlite();
    const company = safeGet(db, "SELECT * FROM companies WHERE id = ?", [companyId]);
    if (!company) {
      throw new Error(`Company not found: ${companyId}`);
    }

    const include = normalizeInclude(options.include);
    const warnings = new Set<string>();

    const agents = include.agents
      ? safeAll(db, "SELECT * FROM agents WHERE company_id = ? ORDER BY created_at ASC", [companyId]).map(
          (row) => normalizeAgent(row, warnings),
        )
      : [];
    const goals = include.goals
      ? safeAll(db, "SELECT * FROM goals WHERE company_id = ? ORDER BY created_at ASC", [companyId]).map(
          (row) => sanitizeRow(camelizeRow(row), warnings),
        )
      : [];
    const projects = include.projects
      ? safeAll(db, "SELECT * FROM projects WHERE company_id = ? ORDER BY created_at ASC", [companyId]).map(
          (row) => normalizeProject(row, warnings),
        )
      : [];
    const projectWorkspaces = include.projectWorkspaces && include.projects
      ? safeAll(
          db,
          "SELECT * FROM project_workspaces WHERE company_id = ? ORDER BY created_at ASC",
          [companyId],
        ).map((row) => normalizeProjectWorkspace(row, warnings))
      : [];
    const issues = include.issues
      ? safeAll(db, "SELECT * FROM issues WHERE company_id = ? ORDER BY created_at ASC", [companyId]).map(
          (row) => normalizeIssue(row, warnings),
        )
      : [];
    const routines = include.routines
      ? safeAll(db, "SELECT * FROM routines WHERE company_id = ? ORDER BY created_at ASC", [companyId]).map(
          (row) => normalizeRoutine(row, warnings),
        )
      : [];
    const routineTriggers = include.routineTriggers && include.routines
      ? safeAll(
          db,
          "SELECT * FROM routine_triggers WHERE company_id = ? ORDER BY created_at ASC",
          [companyId],
        ).map((row) => normalizeRoutineTrigger(row, warnings))
      : [];
    const skills = include.skills
      ? safeAll(db, "SELECT * FROM company_skills WHERE company_id = ? ORDER BY created_at ASC", [
          companyId,
        ]).map((row) => normalizeSkill(row, warnings))
      : [];
    const secrets = include.secrets
      ? safeAll(db, "SELECT * FROM company_secrets WHERE company_id = ? ORDER BY name ASC", [companyId]).map(
          (row) => normalizeSecret(row, warnings),
        )
      : [];

    if (secrets.length > 0) {
      warnings.add("Secret values were redacted; recreate them in the target company after import.");
    }

    const packageData: PortabilityPackage = {
      packageType: "paperclip.company.portability",
      packageVersion: 1,
      exportedAt: new Date().toISOString(),
      source: {
        companyId,
        companyName: String(company.name),
        issuePrefix: String(company.issue_prefix),
      },
      includes: include,
      warnings: Array.from(warnings),
      counts: EMPTY_COUNTS,
      entities: {
        company: normalizeCompany(company, warnings),
        agents,
        goals,
        projects,
        projectWorkspaces,
        issues,
        routines,
        routineTriggers,
        skills,
        secrets,
      },
      fidelityMap: buildFidelityMap({
        agents,
        goals,
        projects,
        projectWorkspaces,
        issues,
        routines,
        routineTriggers,
        skills,
        secrets,
      }),
    };
    packageData.counts = countsForPackage(packageData);

    return packageData;
  },

  /** Validate and summarize a portable package import. */
  previewImport(input: ImportInput | unknown): ImportPreview {
    const parsed = extractPackage(input);
    const strategy = normalizeCollisionStrategy((input as ImportInput | undefined)?.collisionStrategy);
    const targetCompanyId = getTargetCompanyId(input);
    const previewBase: ImportPreview = {
      valid: false,
      errors: [],
      warnings: [],
      counts: { ...EMPTY_COUNTS },
      entityCounts: { ...EMPTY_COUNTS },
      collisions: [],
      collisionStrategy: strategy,
      targetCompanyId,
      targetCompanyName: null,
    };

    if (!parsed.ok) {
      return {
        ...previewBase,
        errors: [parsed.error],
      };
    }

    const validation = validatePackage(parsed.package);
    const counts = countsForPackage(parsed.package);
    const warnings = new Set<string>([
      ...parsed.package.warnings,
      ...validation.warnings,
      ...warningsForPackage(parsed.package),
    ]);
    const db = getSqlite();
    let targetCompanyName: string | null = null;

    if (targetCompanyId) {
      const target = safeGet(db, "SELECT * FROM companies WHERE id = ?", [targetCompanyId]);
      if (!target) {
        validation.errors.push(`Target company not found: ${targetCompanyId}`);
      } else {
        targetCompanyName = target.name ?? null;
      }
    }

    return {
      valid: validation.errors.length === 0,
      errors: validation.errors,
      warnings: Array.from(warnings),
      counts,
      entityCounts: counts,
      collisions: validation.errors.length === 0
        ? detectCollisions(parsed.package, targetCompanyId, strategy)
        : [],
      collisionStrategy: strategy,
      targetCompanyId,
      targetCompanyName,
    };
  },

  /** Apply a portable package import. */
  importApply(input: ImportInput): ImportApplyResult {
    const preview = this.previewImport(input);
    if (!preview.valid) {
      return {
        ...preview,
        company: { id: null, name: null, action: "unchanged" },
        idMap: emptyIdMap(),
        created: emptyImportCounts(),
        skipped: emptyImportCounts(),
        replaced: emptyImportCounts(),
        summary: "Import did not run because the package is invalid.",
      };
    }

    const parsed = extractPackage(input);
    if (!parsed.ok) {
      return {
        ...preview,
        valid: false,
        errors: [parsed.error],
        company: { id: null, name: null, action: "unchanged" },
        idMap: emptyIdMap(),
        created: emptyImportCounts(),
        skipped: emptyImportCounts(),
        replaced: emptyImportCounts(),
        summary: "Import did not run because the package is invalid.",
      };
    }

    const db = getSqlite();
    const pkg = parsed.package;
    const strategy = normalizeCollisionStrategy(input.collisionStrategy);
    const include = normalizeInclude(input.include ?? packageInclude(pkg));
    const idMap = emptyIdMap();
    const created = emptyImportCounts();
    const skipped = emptyImportCounts();
    const replaced = emptyImportCounts();
    const warnings = new Set<string>(preview.warnings);
    const now = nowEpoch();
    let companyResult: ImportApplyResult["company"] = {
      id: null,
      name: null,
      action: "unchanged",
    };

    const runImport = db.transaction(() => {
      const targetCompanyId = input.targetCompanyId ?? input.target?.companyId ?? null;
      const companyRow = targetCompanyId
        ? safeGet(db, "SELECT * FROM companies WHERE id = ?", [targetCompanyId])
        : null;

      // A company can disappear between preview and apply. Never turn a
      // targeted import into a new-company request.
      if (targetCompanyId && !companyRow) throw new Error("Target company not found");
      if (companyRow) {
        companyResult = {
          id: companyRow.id,
          name: companyRow.name ?? null,
          action: "merged",
        };
      } else {
        const createdCompany = createImportedCompany(db, pkg, input);
        created.companies += 1;
        companyResult = {
          id: createdCompany.id,
          name: createdCompany.name,
          action: "created",
        };
      }

      if (!companyResult.id) {
        throw new Error("Unable to determine target company");
      }

      idMap.companies[pkg.entities.company.id] = companyResult.id;

      const targetCompany = safeGet(db, "SELECT * FROM companies WHERE id = ?", [companyResult.id]);
      if (!targetCompany) {
        throw new Error("Target company not found after creation");
      }

      const agentPatchQueue: Array<{ targetId: string; reportsTo: string | null }> = [];
      if (include.agents) {
        importAgents(db, pkg, companyResult.id, strategy, idMap, created, skipped, replaced, agentPatchQueue);
        for (const patch of agentPatchQueue) {
          const mappedReportsTo = patch.reportsTo ? idMap.agents[patch.reportsTo] ?? null : null;
          updateAvailable(db, "agents", patch.targetId, { reports_to: mappedReportsTo, updated_at: now });
        }
      }

      const goalPatchQueue: Array<{ targetId: string; parentId: string | null }> = [];
      if (include.goals) {
        importGoals(db, pkg, companyResult.id, strategy, idMap, created, skipped, replaced, goalPatchQueue);
        for (const patch of goalPatchQueue) {
          const mappedParent = patch.parentId ? idMap.goals[patch.parentId] ?? null : null;
          updateAvailable(db, "goals", patch.targetId, { parent_id: mappedParent, updated_at: now });
        }
      }

      if (include.projects) {
        importProjects(db, pkg, companyResult.id, strategy, idMap, created, skipped, replaced);
      }
      if (include.projectWorkspaces && include.projects) {
        importProjectWorkspaces(db, pkg, companyResult.id, strategy, idMap, created, skipped, replaced);
        patchPrimaryWorkspaces(db, pkg, idMap);
      }

      const issuePatchQueue: Array<{ targetId: string; parentId: string | null; ancestors: string[] }> = [];
      if (include.issues) {
        importIssues(
          db,
          pkg,
          companyResult.id,
          strategy,
          idMap,
          created,
          skipped,
          replaced,
          issuePatchQueue,
        );
        for (const patch of issuePatchQueue) {
          const mappedParent = patch.parentId ? idMap.issues[patch.parentId] ?? null : null;
          const mappedAncestors = patch.ancestors
            .map((id) => idMap.issues[id])
            .filter((id): id is string => Boolean(id));
          updateAvailable(db, "issues", patch.targetId, {
            parent_id: mappedParent,
            ancestors: JSON.stringify(mappedAncestors),
            updated_at: now,
          });
        }
      }

      if (include.routines) {
        importRoutines(db, pkg, companyResult.id, strategy, input, idMap, created, skipped, replaced, warnings);
      }
      if (include.routineTriggers && include.routines) {
        importRoutineTriggers(db, pkg, companyResult.id, strategy, input, idMap, created, skipped, replaced);
      }
      if (include.issues && include.routines) {
        patchRoutineOriginIssues(db, pkg, idMap);
      }
      if (include.skills) {
        importSkills(db, pkg, companyResult.id, strategy, idMap, created, skipped, replaced);
      }

      logImportSummary(db, companyResult.id, input.actorId ?? null, {
        sourceCompanyId: pkg.source.companyId,
        sourceCompanyName: pkg.source.companyName,
        created,
        skipped,
        replaced,
      });
    });

    runImport();

    return {
      ...preview,
      warnings: Array.from(warnings),
      company: companyResult,
      idMap,
      created,
      skipped,
      replaced,
      summary: `Imported company package into ${companyResult.name ?? companyResult.id}.`,
    };
  },

  /** Estimate the number of files in a portable package. */
  estimateFileCount(packageData: PortabilityPackage): number {
    return (
      2 +
      packageData.entities.agents.length +
      packageData.entities.projects.length +
      packageData.entities.issues.length +
      packageData.entities.skills.length
    );
  },
};

function normalizeCompany(row: Row, warnings: Set<string>): Row {
  const json = sanitizeRow(camelizeRow(row), warnings);
  return {
    id: json.id,
    name: json.name,
    description: json.description ?? null,
    status: json.status ?? "active",
    issuePrefix: json.issuePrefix,
    issueCounter: Number(json.issueCounter ?? 0),
    brandColor: json.brandColor ?? null,
    logoAssetId: null,
    budgetMonthlyCents: Number(json.budgetMonthlyCents ?? json.monthlyBudget ?? 0),
    spentMonthlyCents: Number(json.spentMonthlyCents ?? json.currentMonthSpend ?? 0),
    requireBoardApprovalForNewAgents: Boolean(
      json.requireBoardApprovalForNewAgents ?? json.requireBoardApproval ?? false,
    ),
    feedbackDataSharingEnabled: Boolean(
      json.feedbackDataSharingEnabled ?? json.feedbackSharing ?? false,
    ),
    createdAt: json.createdAt ?? null,
    updatedAt: json.updatedAt ?? null,
  };
}

function normalizeAgent(row: Row, warnings: Set<string>): Row {
  const json = sanitizeRow(parseJsonColumns(camelizeRow(row), [
    "capabilities",
    "runtimeConfig",
    "adapterConfig",
    "permissions",
    "metadata",
  ]), warnings);
  const metadata = asObject(json.metadata);
  return {
    id: json.id,
    name: json.name,
    urlKey: json.urlKey,
    role: json.role ?? "general",
    title: json.title ?? null,
    icon: json.icon ?? null,
    status: json.status === "running" ? "idle" : json.status ?? "active",
    reportsTo: json.reportsTo ?? null,
    capabilities: json.capabilities ?? [],
    adapterType: json.adapterType ?? json.runtimeType ?? "claude_local",
    runtimeType: json.runtimeType ?? json.adapterType ?? "claude_local",
    runtimeConfig: json.runtimeConfig ?? json.adapterConfig ?? {},
    permissions: json.permissions ?? {},
    metadata: {
      ...metadata,
      timerHeartbeatEnabled: false,
    },
    budgetMonthlyCents: Number(json.budgetMonthlyCents ?? json.monthlyBudget ?? 0),
    createdAt: json.createdAt ?? null,
    updatedAt: json.updatedAt ?? null,
  };
}

function normalizeProject(row: Row, warnings: Set<string>): Row {
  const json = sanitizeRow(parseJsonColumns(camelizeRow(row), ["envBindings"]), warnings);
  return {
    id: json.id,
    urlKey: json.urlKey,
    name: json.name,
    description: json.description ?? null,
    status: json.status ?? "backlog",
    leadAgentId: json.leadAgentId ?? null,
    targetDate: json.targetDate ?? null,
    color: json.color ?? null,
    envBindings: json.envBindings ?? {},
    workspacePolicy: json.workspacePolicy ?? null,
    codebaseSummary: json.codebaseSummary ?? null,
    primaryWorkspaceId: json.primaryWorkspaceId ?? null,
    createdAt: json.createdAt ?? null,
    updatedAt: json.updatedAt ?? null,
  };
}

function normalizeProjectWorkspace(row: Row, warnings: Set<string>): Row {
  const json = sanitizeRow(parseJsonColumns(camelizeRow(row), [
    "refs",
    "runtimeConfig",
    "providerMeta",
  ]), warnings);
  if (json.localCwd) {
    warnings.add("Local workspace paths were stripped from project workspaces.");
  }
  return {
    id: json.id,
    projectId: json.projectId,
    sourceType: json.sourceType ?? "local_path",
    repoUrl: json.repoUrl ?? null,
    refs: json.refs ?? [],
    defaultRef: json.defaultRef ?? null,
    localCwd: null,
    setupCommand: json.setupCommand ?? null,
    cleanupCommand: json.cleanupCommand ?? null,
    runtimeConfig: json.runtimeConfig ?? {},
    visibility: json.visibility ?? "private",
    providerMeta: json.providerMeta ?? {},
    isPrimary: Boolean(json.isPrimary),
    sharedKey: json.sharedKey ?? null,
    createdAt: json.createdAt ?? null,
    updatedAt: json.updatedAt ?? null,
  };
}

function normalizeIssue(row: Row, warnings: Set<string>): Row {
  const json = sanitizeRow(parseJsonColumns(camelizeRow(row), [
    "ancestors",
    "assigneeRuntimeOverrides",
    "executionPolicy",
    "executionState",
  ]), warnings);
  return {
    id: json.id,
    projectId: json.projectId ?? null,
    projectWorkspaceId: json.projectWorkspaceId ?? null,
    goalId: json.goalId ?? null,
    parentId: json.parentId ?? null,
    ancestors: json.ancestors ?? [],
    title: json.title,
    description: json.description ?? null,
    status: json.status ?? "backlog",
    priority: json.priority ?? "medium",
    agentAssigneeId: json.agentAssigneeId ?? null,
    issueNumber: Number(json.issueNumber ?? 0),
    identifier: json.identifier ?? null,
    originKind: json.originKind ?? "manual",
    originId: json.originId ?? null,
    requestDepth: Number(json.requestDepth ?? 0),
    billingCode: json.billingCode ?? null,
    assigneeRuntimeOverrides: json.assigneeRuntimeOverrides ?? {},
    executionPolicy: json.executionPolicy ?? null,
    createdAt: json.createdAt ?? null,
    updatedAt: json.updatedAt ?? null,
  };
}

function normalizeRoutine(row: Row, warnings: Set<string>): Row {
  const json = sanitizeRow(parseJsonColumns(camelizeRow(row), ["variables"]), warnings);
  return {
    id: json.id,
    projectId: json.projectId ?? null,
    goalId: json.goalId ?? null,
    parentIssueId: json.parentIssueId ?? null,
    title: json.title,
    description: json.description ?? null,
    assigneeId: json.assigneeId ?? null,
    priority: json.priority ?? "medium",
    status: json.status ?? "active",
    concurrencyPolicy: json.concurrencyPolicy ?? "coalesce_if_active",
    catchUpPolicy: json.catchUpPolicy ?? "skip_missed",
    variables: json.variables ?? [],
    createdAt: json.createdAt ?? null,
    updatedAt: json.updatedAt ?? null,
  };
}

function normalizeRoutineTrigger(row: Row, warnings: Set<string>): Row {
  const json = sanitizeRow(camelizeRow(row), warnings);
  if (row.signing_secret) {
    warnings.add("Routine trigger signing secrets were redacted.");
  }
  return {
    id: json.id,
    routineId: json.routineId,
    type: json.type ?? json.kind ?? "schedule",
    cronExpression: json.cronExpression ?? null,
    timezone: json.timezone ?? "UTC",
    publicTriggerId: json.publicTriggerId ?? json.publicId ?? null,
    signingMode: json.signingMode ?? "none",
    signingSecret: row.signing_secret ? REDACTED : null,
    createdAt: json.createdAt ?? null,
    updatedAt: json.updatedAt ?? null,
  };
}

function normalizeSkill(row: Row, warnings: Set<string>): Row {
  const json = sanitizeRow(parseJsonColumns(camelizeRow(row), [
    "schema",
    "fileInventory",
    "metadata",
    "categories",
  ]), warnings);
  return {
    ...json,
    id: json.id,
    key: json.key,
    slug: json.slug ?? json.key,
    name: json.name,
    description: json.description ?? null,
    markdown: json.markdown ?? "",
    sourceType: json.sourceType ?? "manual",
    sourceLocator: json.sourceLocator ?? json.sourceUrl ?? null,
    sourceRef: json.sourceRef ?? json.version ?? null,
    active: json.active === undefined ? true : Boolean(json.active),
  };
}

function normalizeSecret(row: Row, warnings: Set<string>): Row {
  const json = sanitizeRow(camelizeRow(row), warnings);
  return {
    id: json.id,
    name: json.name,
    description: json.description ?? null,
    provider: json.provider ?? "local",
    externalRef: json.externalRef ? REDACTED : null,
    value: REDACTED,
    createdAt: json.createdAt ?? null,
    updatedAt: json.updatedAt ?? null,
  };
}

function importAgents(
  db: Db,
  pkg: PortabilityPackage,
  companyId: string,
  strategy: CollisionStrategy,
  idMap: Record<string, Record<string, string>>,
  created: Record<string, number>,
  skipped: Record<string, number>,
  replaced: Record<string, number>,
  patchQueue: Array<{ targetId: string; reportsTo: string | null }>,
) {
  const used = new Set(
    safeAll(db, "SELECT url_key FROM agents WHERE company_id = ?", [companyId]).map((row) => String(row.url_key)),
  );
  for (const agent of pkg.entities.agents) {
    const oldId = String(agent.id);
    const requestedKey = String(agent.urlKey ?? slugify(agent.name ?? "agent"));
    const existing = safeGet(db, "SELECT * FROM agents WHERE company_id = ? AND url_key = ?", [
      companyId,
      requestedKey,
    ]);

    if (existing && strategy === "skip") {
      idMap.agents[oldId] = existing.id;
      skipped.agents += 1;
      continue;
    }

    const targetId = existing && strategy === "replace" ? existing.id : randomUUID();
    const urlKey = existing && strategy === "rename"
      ? uniqueSlug(requestedKey, used)
      : requestedKey;
    used.add(urlKey);

    const values = {
      id: targetId,
      company_id: companyId,
      name: agent.name,
      url_key: urlKey,
      role: agent.role ?? "general",
      title: agent.title ?? null,
      icon: agent.icon ?? null,
      status: normalizeAgentStatus(agent.status),
      reports_to: null,
      capabilities: JSON.stringify(agent.capabilities ?? []),
      runtime_type: agent.runtimeType ?? agent.adapterType ?? "claude_local",
      adapter_type: agent.adapterType ?? agent.runtimeType ?? "claude_local",
      runtime_config: JSON.stringify(agent.runtimeConfig ?? agent.adapterConfig ?? {}),
      adapter_config: JSON.stringify(agent.adapterConfig ?? agent.runtimeConfig ?? {}),
      monthly_budget: agent.budgetMonthlyCents ?? null,
      budget_monthly_cents: agent.budgetMonthlyCents ?? 0,
      current_month_spend: 0,
      spent_monthly_cents: 0,
      permissions: JSON.stringify(agent.permissions ?? {}),
      last_heartbeat_at: null,
      metadata: JSON.stringify({
        ...asObject(agent.metadata),
        importedFromId: oldId,
        importedAt: new Date().toISOString(),
        timerHeartbeatEnabled: false,
      }),
      created_at: nowEpoch(),
      updated_at: nowEpoch(),
    };

    if (existing && strategy === "replace") {
      updateAvailable(db, "agents", targetId, values);
      replaced.agents += 1;
    } else {
      insertAvailable(db, "agents", values);
      created.agents += 1;
    }
    idMap.agents[oldId] = targetId;
    patchQueue.push({ targetId, reportsTo: agent.reportsTo ?? null });
  }
}

function importGoals(
  db: Db,
  pkg: PortabilityPackage,
  companyId: string,
  strategy: CollisionStrategy,
  idMap: Record<string, Record<string, string>>,
  created: Record<string, number>,
  skipped: Record<string, number>,
  replaced: Record<string, number>,
  patchQueue: Array<{ targetId: string; parentId: string | null }>,
) {
  for (const goal of pkg.entities.goals) {
    const oldId = String(goal.id);
    const existing = safeGet(
      db,
      "SELECT * FROM goals WHERE company_id = ? AND title = ? AND level = ?",
      [companyId, goal.title, goal.level ?? "company"],
    );
    if (existing && strategy === "skip") {
      idMap.goals[oldId] = existing.id;
      skipped.goals += 1;
      continue;
    }

    const targetId = existing && strategy === "replace" ? existing.id : randomUUID();
    const values = {
      id: targetId,
      company_id: companyId,
      title: goal.title,
      description: goal.description ?? null,
      level: goal.level ?? "company",
      status: goal.status ?? "planned",
      parent_id: null,
      owner_agent_id: goal.ownerAgentId ? idMap.agents[goal.ownerAgentId] ?? null : null,
      created_at: nowEpoch(),
      updated_at: nowEpoch(),
    };

    if (existing && strategy === "replace") {
      updateAvailable(db, "goals", targetId, values);
      replaced.goals += 1;
    } else {
      insertAvailable(db, "goals", values);
      created.goals += 1;
    }
    idMap.goals[oldId] = targetId;
    patchQueue.push({ targetId, parentId: goal.parentId ?? null });
  }
}

function importProjects(
  db: Db,
  pkg: PortabilityPackage,
  companyId: string,
  strategy: CollisionStrategy,
  idMap: Record<string, Record<string, string>>,
  created: Record<string, number>,
  skipped: Record<string, number>,
  replaced: Record<string, number>,
) {
  const used = new Set(
    safeAll(db, "SELECT url_key FROM projects WHERE company_id = ?", [companyId]).map((row) => String(row.url_key)),
  );
  for (const project of pkg.entities.projects) {
    const oldId = String(project.id);
    const requestedKey = String(project.urlKey ?? slugify(project.name ?? "project"));
    const existing = safeGet(db, "SELECT * FROM projects WHERE company_id = ? AND url_key = ?", [
      companyId,
      requestedKey,
    ]);

    if (existing && strategy === "skip") {
      idMap.projects[oldId] = existing.id;
      skipped.projects += 1;
      continue;
    }

    const targetId = existing && strategy === "replace" ? existing.id : randomUUID();
    const urlKey = existing && strategy === "rename"
      ? uniqueSlug(requestedKey, used)
      : requestedKey;
    used.add(urlKey);
    const values = {
      id: targetId,
      company_id: companyId,
      url_key: urlKey,
      name: project.name,
      description: project.description ?? null,
      status: normalizeProjectStatus(project.status),
      lead_agent_id: project.leadAgentId ? idMap.agents[project.leadAgentId] ?? null : null,
      target_date: project.targetDate ?? null,
      color: project.color ?? null,
      env_bindings: JSON.stringify(project.envBindings ?? {}),
      workspace_policy: project.workspacePolicy ?? null,
      execution_workspace_policy: project.workspacePolicy ?? null,
      codebase_summary: project.codebaseSummary ?? null,
      primary_workspace_id: null,
      created_at: nowEpoch(),
      updated_at: nowEpoch(),
    };

    if (existing && strategy === "replace") {
      updateAvailable(db, "projects", targetId, values);
      replaced.projects += 1;
    } else {
      insertAvailable(db, "projects", values);
      created.projects += 1;
    }
    idMap.projects[oldId] = targetId;
  }
}

function importProjectWorkspaces(
  db: Db,
  pkg: PortabilityPackage,
  companyId: string,
  strategy: CollisionStrategy,
  idMap: Record<string, Record<string, string>>,
  created: Record<string, number>,
  skipped: Record<string, number>,
  replaced: Record<string, number>,
) {
  for (const workspace of pkg.entities.projectWorkspaces) {
    const projectId = workspace.projectId ? idMap.projects[workspace.projectId] : null;
    if (!projectId) {
      skipped.projectWorkspaces += 1;
      continue;
    }
    const existing = workspace.repoUrl
      ? safeGet(
          db,
          "SELECT * FROM project_workspaces WHERE project_id = ? AND repo_url = ? AND COALESCE(default_ref, '') = COALESCE(?, '')",
          [projectId, workspace.repoUrl, workspace.defaultRef ?? ""],
        )
      : null;

    if (existing && strategy === "skip") {
      idMap.projectWorkspaces[String(workspace.id)] = existing.id;
      skipped.projectWorkspaces += 1;
      continue;
    }

    const targetId = existing && strategy === "replace" ? existing.id : randomUUID();
    const values = {
      id: targetId,
      project_id: projectId,
      company_id: companyId,
      source_type: workspace.sourceType ?? "local_path",
      repo_url: workspace.repoUrl ?? null,
      refs: JSON.stringify(workspace.refs ?? []),
      default_ref: workspace.defaultRef ?? null,
      local_cwd: null,
      cwd: null,
      setup_command: workspace.setupCommand ?? null,
      cleanup_command: workspace.cleanupCommand ?? null,
      runtime_config: JSON.stringify(workspace.runtimeConfig ?? {}),
      visibility: workspace.visibility ?? "private",
      provider_meta: JSON.stringify(workspace.providerMeta ?? {}),
      metadata: JSON.stringify(workspace.providerMeta ?? {}),
      is_primary: workspace.isPrimary ? 1 : 0,
      shared_key: workspace.sharedKey ?? null,
      shared_workspace_key: workspace.sharedKey ?? null,
      created_at: nowEpoch(),
      updated_at: nowEpoch(),
    };

    if (existing && strategy === "replace") {
      updateAvailable(db, "project_workspaces", targetId, values);
      replaced.projectWorkspaces += 1;
    } else {
      insertAvailable(db, "project_workspaces", values);
      created.projectWorkspaces += 1;
    }
    idMap.projectWorkspaces[String(workspace.id)] = targetId;
  }
}

function importIssues(
  db: Db,
  pkg: PortabilityPackage,
  companyId: string,
  strategy: CollisionStrategy,
  idMap: Record<string, Record<string, string>>,
  created: Record<string, number>,
  skipped: Record<string, number>,
  replaced: Record<string, number>,
  patchQueue: Array<{ targetId: string; parentId: string | null; ancestors: string[] }>,
) {
  for (const issue of pkg.entities.issues) {
    const oldId = String(issue.id);
    const existing = safeGet(db, "SELECT * FROM issues WHERE company_id = ? AND title = ?", [
      companyId,
      issue.title,
    ]);

    if (existing && strategy === "skip") {
      idMap.issues[oldId] = existing.id;
      skipped.issues += 1;
      continue;
    }

    const targetId = existing && strategy === "replace" ? existing.id : randomUUID();
    const issueIdentity = existing && strategy === "replace"
      ? { issueNumber: existing.issue_number, identifier: existing.identifier }
      : nextIssueIdentity(db, companyId);
    const values = {
      id: targetId,
      company_id: companyId,
      project_id: issue.projectId ? idMap.projects[issue.projectId] ?? null : null,
      project_workspace_id: issue.projectWorkspaceId
        ? idMap.projectWorkspaces[issue.projectWorkspaceId] ?? null
        : null,
      goal_id: issue.goalId ? idMap.goals[issue.goalId] ?? null : null,
      parent_id: null,
      ancestors: JSON.stringify([]),
      title: issue.title,
      description: issue.description ?? null,
      status: normalizeIssueStatus(issue.status),
      priority: issue.priority ?? "medium",
      agent_assignee_id: issue.agentAssigneeId ? idMap.agents[issue.agentAssigneeId] ?? null : null,
      human_assignee_id: null,
      creator_type: "system",
      creator_id: null,
      issue_number: issueIdentity.issueNumber,
      identifier: issueIdentity.identifier,
      origin_kind: issue.originKind ?? "manual",
      origin_id: null,
      request_depth: issue.requestDepth ?? 0,
      billing_code: issue.billingCode ?? null,
      assignee_runtime_overrides: JSON.stringify(issue.assigneeRuntimeOverrides ?? {}),
      assignee_adapter_overrides: JSON.stringify(issue.assigneeRuntimeOverrides ?? {}),
      execution_policy: issue.executionPolicy ? JSON.stringify(issue.executionPolicy) : null,
      execution_state: null,
      execution_workspace_id: null,
      created_at: nowEpoch(),
      updated_at: nowEpoch(),
    };

    if (existing && strategy === "replace") {
      updateAvailable(db, "issues", targetId, values);
      replaced.issues += 1;
    } else {
      insertAvailable(db, "issues", values);
      created.issues += 1;
    }
    idMap.issues[oldId] = targetId;
    patchQueue.push({
      targetId,
      parentId: issue.parentId ?? null,
      ancestors: Array.isArray(issue.ancestors) ? issue.ancestors.map(String) : [],
    });
  }
}

function importRoutines(
  db: Db,
  pkg: PortabilityPackage,
  companyId: string,
  strategy: CollisionStrategy,
  input: ImportInput,
  idMap: Record<string, Record<string, string>>,
  created: Record<string, number>,
  skipped: Record<string, number>,
  replaced: Record<string, number>,
  warnings: Set<string>,
) {
  const scheduleRoutineIds = new Set(
    pkg.entities.routineTriggers
      .filter((trigger) => String(trigger.type ?? "schedule") === "schedule")
      .map((trigger) => String(trigger.routineId)),
  );

  for (const routine of pkg.entities.routines) {
    const oldId = String(routine.id);
    const existing = safeGet(db, "SELECT * FROM routines WHERE company_id = ? AND title = ?", [
      companyId,
      routine.title,
    ]);
    if (existing && strategy === "skip") {
      idMap.routines[oldId] = existing.id;
      skipped.routines += 1;
      continue;
    }

    const targetId = existing && strategy === "replace" ? existing.id : randomUUID();
    const shouldPause = !input.enableImportedTimers && scheduleRoutineIds.has(oldId);
    if (shouldPause) {
      warnings.add("Imported scheduled routines were paused by default.");
    }
    const values = {
      id: targetId,
      company_id: companyId,
      project_id: routine.projectId ? idMap.projects[routine.projectId] ?? null : null,
      goal_id: routine.goalId ? idMap.goals[routine.goalId] ?? null : null,
      parent_issue_id: routine.parentIssueId ? idMap.issues[routine.parentIssueId] ?? null : null,
      title: routine.title,
      description: routine.description ?? null,
      assignee_id: routine.assigneeId ? idMap.agents[routine.assigneeId] ?? null : null,
      assignee_agent_id: routine.assigneeId ? idMap.agents[routine.assigneeId] ?? null : null,
      priority: routine.priority ?? "medium",
      status: shouldPause ? "paused" : routine.status ?? "active",
      concurrency_policy: routine.concurrencyPolicy ?? "coalesce_if_active",
      catch_up_policy: routine.catchUpPolicy ?? "skip_missed",
      variables: JSON.stringify(routine.variables ?? []),
      created_by_id: input.actorId ?? null,
      created_by_user_id: input.actorId ?? null,
      updated_by_id: input.actorId ?? null,
      updated_by_user_id: input.actorId ?? null,
      last_triggered_at: null,
      last_enqueued_at: null,
      created_at: nowEpoch(),
      updated_at: nowEpoch(),
    };

    if (existing && strategy === "replace") {
      updateAvailable(db, "routines", targetId, values);
      replaced.routines += 1;
    } else {
      insertAvailable(db, "routines", values);
      created.routines += 1;
    }
    idMap.routines[oldId] = targetId;
  }
}

function importRoutineTriggers(
  db: Db,
  pkg: PortabilityPackage,
  companyId: string,
  strategy: CollisionStrategy,
  input: ImportInput,
  idMap: Record<string, Record<string, string>>,
  created: Record<string, number>,
  skipped: Record<string, number>,
  replaced: Record<string, number>,
) {
  for (const trigger of pkg.entities.routineTriggers) {
    const routineId = trigger.routineId ? idMap.routines[trigger.routineId] : null;
    if (!routineId) {
      skipped.routineTriggers += 1;
      continue;
    }
    const existing = safeGet(
      db,
      "SELECT * FROM routine_triggers WHERE routine_id = ? AND type = ? AND COALESCE(cron_expression, '') = COALESCE(?, '')",
      [routineId, trigger.type ?? "schedule", trigger.cronExpression ?? ""],
    );
    if (existing && strategy === "skip") {
      idMap.routineTriggers[String(trigger.id)] = existing.id;
      skipped.routineTriggers += 1;
      continue;
    }

    const targetId = existing && strategy === "replace" ? existing.id : randomUUID();
    const triggerType = trigger.type ?? "schedule";
    const publicId = triggerType === "webhook" ? randomUUID() : null;
    const values = {
      id: targetId,
      routine_id: routineId,
      company_id: companyId,
      type: triggerType,
      kind: triggerType,
      enabled: input.enableImportedTimers ? 1 : 0,
      cron_expression: trigger.cronExpression ?? null,
      timezone: trigger.timezone ?? "UTC",
      public_trigger_id: publicId,
      public_id: publicId,
      signing_mode: "none",
      signing_secret: null,
      secret_id: null,
      next_run_at: null,
      last_fired_at: null,
      created_at: nowEpoch(),
      updated_at: nowEpoch(),
    };

    if (existing && strategy === "replace") {
      updateAvailable(db, "routine_triggers", targetId, values);
      replaced.routineTriggers += 1;
    } else {
      insertAvailable(db, "routine_triggers", values);
      created.routineTriggers += 1;
    }
    idMap.routineTriggers[String(trigger.id)] = targetId;
  }
}

function importSkills(
  db: Db,
  pkg: PortabilityPackage,
  companyId: string,
  strategy: CollisionStrategy,
  idMap: Record<string, Record<string, string>>,
  created: Record<string, number>,
  skipped: Record<string, number>,
  replaced: Record<string, number>,
) {
  const used = new Set(
    safeAll(db, "SELECT key FROM company_skills WHERE company_id = ?", [companyId]).map((row) => String(row.key)),
  );
  for (const skill of pkg.entities.skills) {
    const oldId = String(skill.id);
    const requestedKey = String(skill.key ?? slugify(skill.name ?? "skill"));
    const existing = safeGet(db, "SELECT * FROM company_skills WHERE company_id = ? AND key = ?", [
      companyId,
      requestedKey,
    ]);

    if (existing && strategy === "skip") {
      idMap.skills[oldId] = existing.id;
      skipped.skills += 1;
      continue;
    }

    const targetId = existing && strategy === "replace" ? existing.id : randomUUID();
    const key = existing && strategy === "rename" ? uniqueSlug(requestedKey, used) : requestedKey;
    used.add(key);
    const values = {
      id: targetId,
      company_id: companyId,
      key,
      slug: skill.slug ?? key,
      name: skill.name,
      description: skill.description ?? null,
      markdown: skill.markdown ?? "",
      source_type: skill.sourceType ?? "manual",
      source_url: skill.sourceUrl ?? null,
      source_locator: skill.sourceLocator ?? null,
      source_ref: skill.sourceRef ?? null,
      schema: JSON.stringify(skill.schema ?? {}),
      trust_level: skill.trustLevel ?? "markdown_only",
      compatibility: skill.compatibility ?? "unknown",
      file_inventory: JSON.stringify(skill.fileInventory ?? []),
      metadata: JSON.stringify(skill.metadata ?? null),
      endpoint_url: skill.endpointUrl ?? null,
      endpoint_method: skill.endpointMethod ?? "POST",
      version: skill.version ?? skill.sourceRef ?? null,
      active: skill.active === false ? 0 : 1,
      created_at: nowEpoch(),
      updated_at: nowEpoch(),
    };

    if (existing && strategy === "replace") {
      updateAvailable(db, "company_skills", targetId, values);
      replaced.skills += 1;
    } else {
      insertAvailable(db, "company_skills", values);
      created.skills += 1;
    }
    idMap.skills[oldId] = targetId;
  }
}

function patchPrimaryWorkspaces(db: Db, pkg: PortabilityPackage, idMap: Record<string, Record<string, string>>) {
  for (const project of pkg.entities.projects) {
    if (!project.primaryWorkspaceId) continue;
    const mappedProject = idMap.projects[project.id];
    const mappedWorkspace = idMap.projectWorkspaces[project.primaryWorkspaceId];
    if (!mappedProject || !mappedWorkspace) continue;
    updateAvailable(db, "projects", mappedProject, {
      primary_workspace_id: mappedWorkspace,
      updated_at: nowEpoch(),
    });
  }
}

function patchRoutineOriginIssues(db: Db, pkg: PortabilityPackage, idMap: Record<string, Record<string, string>>) {
  for (const issue of pkg.entities.issues) {
    if (issue.originKind !== "routine_execution" || !issue.originId) continue;
    const mappedIssue = idMap.issues[issue.id];
    const mappedRoutine = idMap.routines[issue.originId];
    if (!mappedIssue || !mappedRoutine) continue;
    updateAvailable(db, "issues", mappedIssue, { origin_id: mappedRoutine, updated_at: nowEpoch() });
  }
}

function createImportedCompany(db: Db, pkg: PortabilityPackage, input: ImportInput): Row {
  const company = pkg.entities.company;
  const id = randomUUID();
  const now = nowEpoch();
  const name = input.target?.newCompanyName ?? input.newCompanyName ?? company.name ?? "Imported company";
  const prefix = ensureUniqueIssuePrefix(db, company.issuePrefix ?? generatePrefix(name));
  const values = {
    id,
    name,
    description: company.description ?? null,
    status: "active",
    issue_prefix: prefix,
    issue_counter: 0,
    monthly_budget: company.budgetMonthlyCents ?? 0,
    budget_monthly_cents: company.budgetMonthlyCents ?? 0,
    current_month_spend: 0,
    spent_monthly_cents: 0,
    require_board_approval: company.requireBoardApprovalForNewAgents ? 1 : 0,
    require_board_approval_for_new_agents: company.requireBoardApprovalForNewAgents ? 1 : 0,
    feedback_sharing: 0,
    feedback_data_sharing_enabled: 0,
    brand_color: company.brandColor ?? null,
    logo_asset_id: null,
    created_at: now,
    updated_at: now,
  };
  insertAvailable(db, "companies", values);
  return safeGet(db, "SELECT * FROM companies WHERE id = ?", [id]) ?? { id, name };
}

function detectCollisions(
  pkg: PortabilityPackage,
  targetCompanyId: string | null,
  strategy: CollisionStrategy,
): Row[] {
  const db = getSqlite();
  const collisions: Row[] = [];

  if (!targetCompanyId) {
    const samePrefix = safeGet(db, "SELECT id, name FROM companies WHERE issue_prefix = ?", [
      pkg.entities.company.issuePrefix,
    ]);
    if (samePrefix) {
      collisions.push({
        type: "company",
        key: pkg.entities.company.issuePrefix,
        field: "issuePrefix",
        packageId: pkg.entities.company.id,
        existingId: samePrefix.id,
        strategy,
      });
    }
    return collisions;
  }

  for (const agent of pkg.entities.agents) {
    pushCollision(collisions, "agent", agent.id, agent.urlKey, safeGet(
      db,
      "SELECT id FROM agents WHERE company_id = ? AND url_key = ?",
      [targetCompanyId, agent.urlKey],
    ), strategy);
  }
  for (const goal of pkg.entities.goals) {
    pushCollision(collisions, "goal", goal.id, `${goal.level}:${goal.title}`, safeGet(
      db,
      "SELECT id FROM goals WHERE company_id = ? AND title = ? AND level = ?",
      [targetCompanyId, goal.title, goal.level],
    ), strategy);
  }
  for (const project of pkg.entities.projects) {
    pushCollision(collisions, "project", project.id, project.urlKey, safeGet(
      db,
      "SELECT id FROM projects WHERE company_id = ? AND url_key = ?",
      [targetCompanyId, project.urlKey],
    ), strategy);
  }
  for (const issue of pkg.entities.issues) {
    pushCollision(collisions, "issue", issue.id, issue.title, safeGet(
      db,
      "SELECT id FROM issues WHERE company_id = ? AND title = ?",
      [targetCompanyId, issue.title],
    ), strategy);
  }
  for (const routine of pkg.entities.routines) {
    pushCollision(collisions, "routine", routine.id, routine.title, safeGet(
      db,
      "SELECT id FROM routines WHERE company_id = ? AND title = ?",
      [targetCompanyId, routine.title],
    ), strategy);
  }
  for (const skill of pkg.entities.skills) {
    pushCollision(collisions, "skill", skill.id, skill.key, safeGet(
      db,
      "SELECT id FROM company_skills WHERE company_id = ? AND key = ?",
      [targetCompanyId, skill.key],
    ), strategy);
  }
  return collisions;
}

function pushCollision(
  collisions: Row[],
  type: string,
  packageId: string,
  key: string,
  existing: Row | null,
  strategy: CollisionStrategy,
) {
  if (!existing) return;
  collisions.push({
    type,
    key,
    packageId,
    existingId: existing.id,
    strategy,
  });
}

function validatePackage(pkg: PortabilityPackage): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!pkg || typeof pkg !== "object") {
    errors.push("Package must be a JSON object.");
    return { errors, warnings };
  }
  if (pkg.packageType !== "paperclip.company.portability") {
    errors.push("Package type must be paperclip.company.portability.");
  }
  if (pkg.packageVersion !== 1) {
    errors.push("Only packageVersion 1 is supported.");
  }
  if (!pkg.entities?.company?.name) {
    errors.push("Package is missing company metadata.");
  }
  for (const key of [
    "agents",
    "goals",
    "projects",
    "projectWorkspaces",
    "issues",
    "routines",
    "routineTriggers",
    "skills",
    "secrets",
  ]) {
    if (!Array.isArray((pkg.entities as Row)?.[key])) {
      errors.push(`Package entities.${key} must be an array.`);
    }
  }
  if (containsValue(pkg, REDACTED)) {
    warnings.push("Package contains redacted secret placeholders; provide matching secrets after import.");
  }
  if (containsValue(pkg, LOCAL_PATH_REDACTED)) {
    warnings.push("Package contains stripped local path placeholders.");
  }
  return { errors, warnings };
}

function warningsForPackage(pkg: PortabilityPackage): string[] {
  const warnings = new Set<string>();
  for (const workspace of pkg.entities.projectWorkspaces) {
    if (!String(workspace.repoUrl ?? "").includes("github.com")) continue;
    const refs = [
      workspace.defaultRef,
      ...(Array.isArray(workspace.refs) ? workspace.refs : []),
    ].filter((ref): ref is string => typeof ref === "string" && ref.length > 0);
    if (refs.length === 0 || refs.some((ref) => !isPinnedGitRef(ref))) {
      warnings.add(`Workspace ${workspace.id} uses an unpinned GitHub ref.`);
    }
  }
  if (pkg.entities.secrets.length > 0) {
    warnings.add("Secret values are not included in the package.");
  }
  return Array.from(warnings);
}

function isPinnedGitRef(ref: string): boolean {
  return /^[a-f0-9]{40}$/i.test(ref) || ref.startsWith("refs/tags/");
}

function countsForPackage(pkg: PortabilityPackage): Record<string, number> {
  return {
    companies: pkg.entities.company ? 1 : 0,
    agents: pkg.entities.agents.length,
    goals: pkg.entities.goals.length,
    projects: pkg.entities.projects.length,
    projectWorkspaces: pkg.entities.projectWorkspaces.length,
    issues: pkg.entities.issues.length,
    routines: pkg.entities.routines.length,
    routineTriggers: pkg.entities.routineTriggers.length,
    skills: pkg.entities.skills.length,
    secrets: pkg.entities.secrets.length,
  };
}

function buildFidelityMap(entities: Omit<PortabilityPackage["entities"], "company">) {
  const ids: Record<string, string[]> = {};
  for (const [key, rows] of Object.entries(entities)) {
    ids[key] = rows.map((row) => String(row.id));
  }
  return {
    ids,
    relationships: {
      agentReportsTo: entities.agents
        .filter((agent) => agent.reportsTo)
        .map((agent) => `${agent.id}->${agent.reportsTo}`),
      projectLeadAgent: entities.projects
        .filter((project) => project.leadAgentId)
        .map((project) => `${project.id}->${project.leadAgentId}`),
      issueProject: entities.issues
        .filter((issue) => issue.projectId)
        .map((issue) => `${issue.id}->${issue.projectId}`),
      routineAssignee: entities.routines
        .filter((routine) => routine.assigneeId)
        .map((routine) => `${routine.id}->${routine.assigneeId}`),
    },
  };
}

function extractPackage(input: unknown): { ok: true; package: PortabilityPackage } | { ok: false; error: string } {
  const body = input as ImportInput | undefined;
  let candidate: unknown = body?.package ?? body?.packageData ?? body?.packageJson ?? body?.data ?? input;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return { ok: false, error: "Package JSON could not be parsed." };
    }
  }
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return { ok: false, error: "Package must be provided as an object or JSON string." };
  }
  return { ok: true, package: normalizePackageObject(candidate as Row) };
}

function normalizePackageObject(candidate: Row): PortabilityPackage {
  const entities = candidate.entities ?? {};
  const company = entities.company ?? candidate.company ?? {};
  const normalized: PortabilityPackage = {
    packageType: candidate.packageType ?? "paperclip.company.portability",
    packageVersion: candidate.packageVersion ?? candidate.schemaVersion ?? 1,
    exportedAt: candidate.exportedAt ?? new Date().toISOString(),
    source: candidate.source ?? {
      companyId: company.id ?? "",
      companyName: company.name ?? "",
      issuePrefix: company.issuePrefix ?? "",
    },
    includes: normalizeInclude(candidate.includes ?? candidate.include),
    warnings: Array.isArray(candidate.warnings) ? candidate.warnings.map(String) : [],
    counts: { ...EMPTY_COUNTS },
    entities: {
      company,
      agents: Array.isArray(entities.agents) ? entities.agents : [],
      goals: Array.isArray(entities.goals) ? entities.goals : [],
      projects: Array.isArray(entities.projects) ? entities.projects : [],
      projectWorkspaces: Array.isArray(entities.projectWorkspaces) ? entities.projectWorkspaces : [],
      issues: Array.isArray(entities.issues) ? entities.issues : [],
      routines: Array.isArray(entities.routines) ? entities.routines : [],
      routineTriggers: Array.isArray(entities.routineTriggers) ? entities.routineTriggers : [],
      skills: Array.isArray(entities.skills) ? entities.skills : [],
      secrets: Array.isArray(entities.secrets) ? entities.secrets : [],
    },
    fidelityMap: candidate.fidelityMap ?? { ids: {}, relationships: {} },
  };
  normalized.counts = countsForPackage(normalized);
  return normalized;
}

function packageInclude(pkg: PortabilityPackage): PortabilityInclude {
  return Object.fromEntries(
    Object.entries(DEFAULT_INCLUDE).map(([key]) => [key, pkg.includes[key as EntityType] ?? true]),
  ) as PortabilityInclude;
}

function normalizeInclude(include?: PortabilityInclude): Record<EntityType, boolean> {
  return {
    ...DEFAULT_INCLUDE,
    ...(include ?? {}),
  };
}

function normalizeCollisionStrategy(strategy: unknown): CollisionStrategy {
  return strategy === "skip" || strategy === "replace" || strategy === "rename" ? strategy : "rename";
}

function getTargetCompanyId(input: unknown): string | null {
  const body = input as ImportInput | undefined;
  return body?.targetCompanyId ?? body?.target?.companyId ?? null;
}

function emptyIdMap(): Record<string, Record<string, string>> {
  return {
    companies: {},
    agents: {},
    goals: {},
    projects: {},
    projectWorkspaces: {},
    issues: {},
    routines: {},
    routineTriggers: {},
    skills: {},
  };
}

function emptyImportCounts(): Record<string, number> {
  return {
    companies: 0,
    agents: 0,
    goals: 0,
    projects: 0,
    projectWorkspaces: 0,
    issues: 0,
    routines: 0,
    routineTriggers: 0,
    skills: 0,
  };
}

function insertAvailable(db: Db, table: string, values: Row) {
  const keys = filterExistingColumns(db, table, values);
  if (keys.length === 0) return;
  db.prepare(
    `INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
  ).run(...keys.map((key) => values[key]));
}

function updateAvailable(db: Db, table: string, id: string, values: Row) {
  const keys = filterExistingColumns(db, table, values).filter((key) => key !== "id");
  if (keys.length === 0) return;
  db.prepare(`UPDATE ${table} SET ${keys.map((key) => `${key} = ?`).join(", ")} WHERE id = ?`).run(
    ...keys.map((key) => values[key]),
    id,
  );
}

function filterExistingColumns(db: Db, table: string, values: Row): string[] {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) return [];
  const columns = tableColumns(db, table);
  return Object.keys(values).filter((key) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && columns.has(key));
}

function tableColumns(db: Db, table: string): Set<string> {
  return new Set(safeAll(db, `PRAGMA table_info(${table})`).map((row) => String(row.name)));
}

function safeGet(db: Db, sql: string, params: any[] = []): Row | null {
  try {
    return (db.prepare(sql).get(...params) as Row | undefined) ?? null;
  } catch {
    return null;
  }
}

function safeAll(db: Db, sql: string, params: any[] = []): Row[] {
  try {
    return db.prepare(sql).all(...params) as Row[];
  } catch {
    return [];
  }
}

function camelizeRow(row: Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    out[key.replace(/_([a-z])/g, (_, char: string) => char.toUpperCase())] = value;
  }
  return out;
}

function parseJsonColumns(row: Row, fields: string[]): Row {
  const out = { ...row };
  for (const field of fields) {
    if (field in out) {
      out[field] = parseJson(out[field], out[field]);
    }
  }
  return out;
}

function parseJson(value: unknown, fallback: unknown): unknown {
  if (value === null || value === undefined || typeof value !== "string") return value ?? fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function sanitizeRow(row: Row, warnings: Set<string>): Row {
  return sanitizeValue(row, warnings) as Row;
}

function sanitizeValue(value: unknown, warnings: Set<string>, key = ""): unknown {
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, warnings, key));
  if (!value || typeof value !== "object") {
    if (typeof value === "string" && isLocalPathKey(key) && isLocalPath(value)) {
      warnings.add("Local-only paths were stripped.");
      return LOCAL_PATH_REDACTED;
    }
    return value;
  }
  const out: Row = {};
  for (const [childKey, childValue] of Object.entries(value as Row)) {
    if (isSensitiveKey(childKey) && childValue !== null && childValue !== undefined && childValue !== "") {
      warnings.add("Secret-like configuration values were redacted.");
      out[childKey] = REDACTED;
      continue;
    }
    if (typeof childValue === "string" && isLocalPathKey(childKey) && isLocalPath(childValue)) {
      warnings.add("Local-only paths were stripped.");
      out[childKey] = LOCAL_PATH_REDACTED;
      continue;
    }
    out[childKey] = sanitizeValue(childValue, warnings, childKey);
  }
  return out;
}

function isSensitiveKey(key: string): boolean {
  const normalized = key.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
  return [
    "secret",
    "signingsecret",
    "token",
    "accesstoken",
    "refreshtoken",
    "password",
    "passphrase",
    "apikey",
    "authorization",
    "credential",
    "encryptedvalue",
    "privatekey",
    "keyhash",
  ].some((needle) => normalized.includes(needle));
}

function isLocalPathKey(key: string): boolean {
  const normalized = key.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
  return ["cwd", "localcwd", "path", "localpath", "workspacepath", "rootpath", "directory"].some(
    (needle) => normalized === needle || normalized.endsWith(needle),
  );
}

function isLocalPath(value: string): boolean {
  return value.startsWith("/") || value.startsWith("~/") || /^[A-Za-z]:[\\/]/.test(value);
}

function containsValue(value: unknown, needle: string): boolean {
  if (value === needle) return true;
  if (Array.isArray(value)) return value.some((item) => containsValue(item, needle));
  if (!value || typeof value !== "object") return false;
  return Object.values(value as Row).some((item) => containsValue(item, needle));
}

function asObject(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}

function uniqueSlug(base: string, used: Set<string>): string {
  const clean = slugify(base) || "imported";
  if (!used.has(clean)) return clean;
  let attempt = 2;
  while (used.has(`${clean}-${attempt}`)) {
    attempt += 1;
  }
  return `${clean}-${attempt}`;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}

function generatePrefix(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z]/g, "").toUpperCase();
  return (cleaned.length >= 3 ? cleaned.slice(0, 3) : `${cleaned}XYZ`.slice(0, 3)) || "IMP";
}

function ensureUniqueIssuePrefix(db: Db, requested: string): string {
  const clean = String(requested || "IMP").replace(/[^A-Z]/gi, "").toUpperCase().slice(0, 5) || "IMP";
  if (!safeGet(db, "SELECT id FROM companies WHERE issue_prefix = ?", [clean])) return clean;
  for (let attempt = 2; attempt < 1000; attempt += 1) {
    const candidate = `${clean.slice(0, Math.max(1, 5 - String(attempt).length))}${attempt}`;
    if (!safeGet(db, "SELECT id FROM companies WHERE issue_prefix = ?", [candidate])) return candidate;
  }
  return `${clean.slice(0, 2)}${randomUUID().slice(0, 3).toUpperCase()}`;
}

function nextIssueIdentity(db: Db, companyId: string): { issueNumber: number; identifier: string } {
  const now = nowEpoch();
  db.prepare("UPDATE companies SET issue_counter = issue_counter + 1, updated_at = ? WHERE id = ?").run(
    now,
    companyId,
  );
  const company = safeGet(db, "SELECT issue_prefix, issue_counter FROM companies WHERE id = ?", [companyId]);
  const issueNumber = Number(company?.issue_counter ?? 1);
  return {
    issueNumber,
    identifier: `${company?.issue_prefix ?? "IMP"}-${issueNumber}`,
  };
}

function normalizeAgentStatus(status: unknown): string {
  const value = String(status ?? "active");
  if (value === "running") return "idle";
  return ["active", "paused", "idle", "error", "pending_approval", "terminated"].includes(value)
    ? value
    : "active";
}

function normalizeProjectStatus(status: unknown): string {
  const value = String(status ?? "backlog");
  if (value === "active") return "in_progress";
  return ["backlog", "planned", "in_progress", "completed", "cancelled"].includes(value)
    ? value
    : "backlog";
}

function normalizeIssueStatus(status: unknown): string {
  const value = String(status ?? "backlog");
  return ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"].includes(value)
    ? value
    : "backlog";
}

function logImportSummary(db: Db, companyId: string, actorId: string | null, details: Row) {
  insertAvailable(db, "activity_events", {
    id: randomUUID(),
    company_id: companyId,
    actor_type: actorId ? "board" : "system",
    actor_id: actorId,
    action: "company.imported",
    entity_type: "company",
    entity_id: companyId,
    details: JSON.stringify(details),
    created_at: nowEpoch(),
  });
}
