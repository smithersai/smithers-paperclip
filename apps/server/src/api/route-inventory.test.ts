import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const apiDir = dirname(fileURLToPath(import.meta.url));
const compatibilityDir = join(apiDir, "compatibility-routes");
const compatibilityFiles = readdirSync(compatibilityDir).filter((file) => file.endsWith(".ts"));
const compatibilitySources = compatibilityFiles.map((file) => ({
  file,
  source: readFileSync(join(compatibilityDir, file), "utf8"),
}));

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
  "/companies/:companyId/agent-hires",
  "/companies/:companyId/openclaw/invite-prompt",
  "/companies/:companyId/inbox-dismissals",
  "/companies/:companyId/secret-providers",
  "/companies/:companyId/costs/summary",
  "/companies/:companyId/budgets/overview",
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
  "/execution-workspaces/:id/close-readiness",
  "/execution-workspaces/:id/runtime-services/:action",
  "/heartbeat-runs/:id",
  "/heartbeat-runs/:id/events",
  "/heartbeat-runs/:id/log",
  "/heartbeat-runs/:runId/issues",
  "/workspace-operations/:id/log",
  "/invites/:token/onboarding",
  "/join-requests/:id/claim-api-key",
  "/board-claim/:token",
  "/board-claim/:token/claim",
  "/cli-auth/challenges/:id",
  "/cli-auth/challenges/:id/approve",
  "/cli-auth/challenges/:id/cancel",
];

describe("api route inventory", () => {
  it("removes the broad ui-missing bundle from the route tree", () => {
    expect(compatibilityFiles).not.toContain("ui-missing.ts");
    expect(appSource).not.toContain("uiMissingRoutes");
    expect(appSource).not.toContain("compatibility-routes/ui-missing.js");
    expect(appSource).toContain("paperclipParityRoutes");
    expect(appSource).toContain("compatibility-routes/paperclip-parity.js");
  });

  it("keeps canonical Paperclip paths explicitly registered", () => {
    const missing = canonicalPaperclipRoutes.filter((routePath) =>
      !compatibilitySources.some(({ source }) => source.includes(`"${routePath}"`)),
    );
    expect(missing).toEqual([]);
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
});
