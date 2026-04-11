import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const apiDir = dirname(fileURLToPath(import.meta.url));
const compatibilityDir = join(apiDir, "compatibility-routes");
const compatibilityFiles = readdirSync(compatibilityDir).filter((file) => file.endsWith(".ts"));
const routePathPattern = /\bapp\.(?:get|post|put|patch|delete|all)\(\s*["'`]([^"'`]+)["'`]/g;
const compatibilitySources = compatibilityFiles.map((file) => {
  const source = readFileSync(join(compatibilityDir, file), "utf8");
  const routes = new Set<string>();
  for (const match of source.matchAll(routePathPattern)) {
    routes.add(match[1] as string);
  }
  return { file, source, routes };
});
const paritySource = readFileSync(join(compatibilityDir, "paperclip-parity.ts"), "utf8");

const appSource = readFileSync(join(apiDir, "app.ts"), "utf8");

const canonicalPaperclipRoutes = [
  "/companies/stats",
  "/companies/import/preview",
  "/companies/import",
  "/companies/:companyId/archive",
  "/companies/:companyId/export",
  "/companies/:companyId/exports",
  "/companies/:companyId/exports/preview",
  "/companies/:companyId/org",
  "/companies/:companyId/sidebar-badges",
  "/companies/:companyId/heartbeat-runs",
  "/companies/:companyId/live-runs",
  "/companies/:companyId/execution-workspaces",
  "/companies/:companyId/agent-hires",
  "/companies/:companyId/openclaw/invite-prompt",
  "/companies/:companyId/inbox-dismissals",
  "/companies/:companyId/secret-providers",
  "/companies/:companyId/costs/summary",
  "/companies/:companyId/budgets/overview",
  "/instance/scheduler-heartbeats",
  "/agents/:id",
  "/agents/:id/permissions",
  "/agents/:id/runtime-state",
  "/agents/:id/instructions-bundle",
  "/agents/:id/instructions-bundle/file",
  "/agents/:id/keys",
  "/agents/:id/heartbeat/invoke",
  "/agents/:id/wakeup",
  "/adapters",
  "/adapters/install",
  "/skills/available",
  "/issues/:id",
  "/issues/:id/checkout",
  "/issues/:id/release",
  "/issues/:issueId/comments",
  "/issues/:issueId/activity",
  "/issues/:issueId/runs",
  "/issues/:issueId/approvals",
  "/issues/:issueId/live-runs",
  "/issues/:issueId/active-run",
  "/issues/:issueId/documents/:key/revisions/:revisionId/restore",
  "/approvals/:id",
  "/approvals/:id/approve",
  "/approvals/:id/reject",
  "/approvals/:id/request-revision",
  "/approvals/:id/resubmit",
  "/goals/:id",
  "/projects/:id",
  "/projects/:id/workspaces",
  "/projects/:id/workspaces/:workspaceId/runtime-services/:action",
  "/routines/:id",
  "/routines/:id/run",
  "/routines/:id/triggers",
  "/execution-workspaces/:id",
  "/execution-workspaces/:id/close-readiness",
  "/execution-workspaces/:id/workspace-operations",
  "/execution-workspaces/:id/runtime-services/:action",
  "/heartbeat-runs/:id",
  "/heartbeat-runs/:id/events",
  "/heartbeat-runs/:id/log",
  "/heartbeat-runs/:id/workspace-operations",
  "/heartbeat-runs/:runId/issues",
  "/workspace-operations/:id/log",
  "/agents/:id/config-revisions",
  "/agents/:id/config-revisions/:revisionId",
  "/agents/:id/config-revisions/:revisionId/rollback",
  "/invites/:token/onboarding",
  "/join-requests/:id/claim-api-key",
  "/board-claim/:token",
  "/board-claim/:token/claim",
  "/cli-auth/challenges/:id",
  "/cli-auth/challenges/:id/approve",
  "/cli-auth/challenges/:id/cancel",
];

function routeNeedles(routePath: string): string[] {
  const needles = [routePath];
  if (routePath.startsWith("/instance/")) {
    needles.push(routePath.slice("/instance".length));
  }
  return needles;
}

function ownersForRoute(routePath: string): string[] {
  const needles = routeNeedles(routePath);
  return compatibilitySources
    .filter(({ routes }) =>
      needles.some((needle) =>
        routes.has(needle),
      ),
    )
    .map(({ file }) => file)
    .sort();
}

const canonicalOwners: Record<string, string> = {
  "/board-claim/:token": "access.ts",
  "/board-claim/:token/claim": "access.ts",
  "/join-requests/:id/claim-api-key": "access.ts",
  "/invites/:token/onboarding": "access.ts",
  "/companies/:companyId/openclaw/invite-prompt": "access.ts",
  "/cli-auth/challenges/:id": "access.ts",
  "/cli-auth/challenges/:id/approve": "access.ts",
  "/cli-auth/challenges/:id/cancel": "access.ts",
  "/companies/:companyId/sidebar-badges": "inbox.ts",
  "/agents/:id/instructions-bundle": "agents.ts",
  "/agents/:id/instructions-bundle/file": "agents.ts",
  "/agents/:id/heartbeat/invoke": "agents.ts",
  "/agents/:id/wakeup": "agents.ts",
  "/agents/:id/config-revisions": "agents.ts",
  "/agents/:id/config-revisions/:revisionId": "agents.ts",
  "/agents/:id/config-revisions/:revisionId/rollback": "agents.ts",
  "/instance/scheduler-heartbeats": "settings.ts",
  "/companies/:companyId/heartbeat-runs": "runs.ts",
  "/companies/:companyId/live-runs": "runs.ts",
  "/heartbeat-runs/:id": "runs.ts",
  "/heartbeat-runs/:id/events": "runs.ts",
  "/heartbeat-runs/:id/log": "runs.ts",
  "/workspace-operations/:id/log": "runs.ts",
  "/issues/:issueId/live-runs": "runs.ts",
  "/issues/:issueId/active-run": "runs.ts",
  "/companies/:companyId/execution-workspaces": "execution-workspaces.ts",
  "/execution-workspaces/:id": "execution-workspaces.ts",
  "/execution-workspaces/:id/close-readiness": "execution-workspaces.ts",
  "/execution-workspaces/:id/workspace-operations": "execution-workspaces.ts",
  "/execution-workspaces/:id/runtime-services/:action": "execution-workspaces.ts",
  "/projects/:id/workspaces/:workspaceId/runtime-services/:action": "execution-workspaces.ts",
};

describe("api route inventory", () => {
  it("removes the broad ui-missing bundle from the route tree", () => {
    expect(compatibilityFiles).not.toContain("ui-missing.ts");
    expect(appSource).not.toContain("uiMissingRoutes");
    expect(appSource).not.toContain("compatibility-routes/ui-missing.js");
    expect(appSource).toContain("paperclipParityRoutes");
    expect(appSource).toContain("compatibility-routes/paperclip-parity.js");
    expect(appSource).toContain("runtimeAdapterRoutes");
    expect(appSource).toContain("compatibility-routes/runtime-adapters.js");
    expect(appSource.indexOf("runtimeAdapterRoutes()")).toBeLessThan(
      appSource.indexOf("paperclipParityRoutes()"),
    );
  });

  it("keeps canonical Paperclip paths explicitly registered", () => {
    const missing = canonicalPaperclipRoutes.filter((routePath) =>
      ownersForRoute(routePath).length === 0,
    );
    expect(missing).toEqual([]);
  });

  it("assigns single ownership for canonical routes", () => {
    const multiOwner = canonicalPaperclipRoutes
      .map((routePath) => ({ routePath, owners: ownersForRoute(routePath) }))
      .filter(({ owners }) => owners.length > 1);
    expect(multiOwner).toEqual([]);
  });

  it("pins canonical ownership for migrated parity routes", () => {
    for (const [routePath, owner] of Object.entries(canonicalOwners)) {
      expect(ownersForRoute(routePath)).toEqual([owner]);
    }
  });

  it("prevents wildcard compatibility handlers from owning canonical paths", () => {
    const wildcardPatterns = [
      /app\.all\(\s*["'`]\*/,
      /app\.(?:get|post|put|patch|delete)\(\s*["'`]\/\*["'`]/,
    ];
    const offenders = compatibilitySources.flatMap(({ file, source }) =>
      wildcardPatterns
        .filter((pattern) => pattern.test(source))
        .map((pattern) => ({ file, pattern: pattern.source })),
    );
    expect(offenders).toEqual([]);
  });

  it("moves adapter discovery and lifecycle routes out of the parity catch-all module", () => {
    const movedFromParity = [
      "/skills/available",
      "/companies/:companyId/adapters/:type/models",
      "/companies/:companyId/adapters/:type/detect-model",
      "/companies/:companyId/adapters/:type/test-environment",
      "/adapters",
      "/adapters/:type/config-schema",
      "/adapters/install",
      "/adapters/:type",
      "/adapters/:type/override",
      "/adapters/:type/reload",
      "/adapters/:type/reinstall",
      "/board-claim/:token",
      "/board-claim/:token/claim",
      "/join-requests/:id/claim-api-key",
      "/invites/:token/onboarding",
      "/companies/:companyId/openclaw/invite-prompt",
      "/cli-auth/challenges/:id",
      "/cli-auth/challenges/:id/approve",
      "/cli-auth/challenges/:id/cancel",
      "/companies/:companyId/sidebar-badges",
      "/workspace-operations/:id/log",
      "/instance/scheduler-heartbeats",
      "/companies/:companyId/heartbeat-runs",
      "/companies/:companyId/live-runs",
      "/heartbeat-runs/:id",
      "/heartbeat-runs/:id/events",
      "/heartbeat-runs/:id/log",
      "/issues/:issueId/live-runs",
      "/issues/:issueId/active-run",
      "/companies/:companyId/execution-workspaces",
      "/execution-workspaces/:id",
      "/execution-workspaces/:id/close-readiness",
      "/execution-workspaces/:id/workspace-operations",
      "/execution-workspaces/:id/runtime-services/:action",
      "/projects/:id/workspaces/:workspaceId/runtime-services/:action",
      "/agents/:id/instructions-bundle",
      "/agents/:id/instructions-bundle/file",
      "/agents/:id/heartbeat/invoke",
      "/agents/:id/wakeup",
      "/agents/:id/config-revisions",
      "/agents/:id/config-revisions/:revisionId",
      "/agents/:id/config-revisions/:revisionId/rollback",
    ];
    for (const routePath of movedFromParity) {
      expect(paritySource).not.toContain(`"${routePath}"`);
    }
  });
});
