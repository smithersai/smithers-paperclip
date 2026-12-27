import type { Page, TestInfo } from "@playwright/test";

function requireTestBase(name: string): string {
  const base = process.env[name];
  if (!base) throw new Error("Use the browser suite Playwright config to start isolated servers");
  return base;
}

export const API_BASE = requireTestBase("PAPERCLIP_E2E_API_BASE");
export const UI_BASE = requireTestBase("PAPERCLIP_E2E_UI_BASE");

// ─── Types ───────────────────────────────────────────────────────────
export type Company = { id: string; name: string; issuePrefix: string };
export type Agent = { id: string; name: string; urlKey: string; role: string; status: string };
export type Issue = { id: string; title: string; description: string | null; identifier: string; status: string };
export type IssueComment = { id: string; body: string };
export type Project = { id: string; name: string; urlKey: string; status: string };
export type Goal = { id: string; title: string; status: string; level: string };
export type Routine = { id: string; title: string; status: string };
export type Approval = { id: string; title: string; type: string; status: string };
export type Label = { id: string; name: string; color: string | null };
export type Secret = { id: string; name: string; provider: string };
export type BudgetPolicy = { id: string; scope: string; amount: number; active: boolean };
export type ActivityEvent = { id: string; action: string; entityType: string; entityId: string };
export type Document = { id: string; key: string; title: string; body: string };

// ─── API helper ──────────────────────────────────────────────────────
export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    method: options.method ?? "GET",
    headers: options.body === undefined ? undefined : { "content-type": "application/json" },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${options.method ?? "GET"} ${path} failed: ${response.status} ${text}`);
  }
  return (text ? JSON.parse(text) : undefined) as T;
}

// ─── Reset ───────────────────────────────────────────────────────────
export async function resetCompanies() {
  const companies = await api<Company[]>("/companies");
  for (const company of companies) {
    await api<void>(`/companies/${company.id}`, { method: "DELETE" });
  }
}

// ─── Factory helpers ─────────────────────────────────────────────────
export async function createCompany(name: string) {
  return api<Company>("/companies", { method: "POST", body: { name } });
}

export async function createAgent(companyId: string, name: string, extras: Record<string, unknown> = {}) {
  return api<Agent>(`/companies/${companyId}/agents`, {
    method: "POST",
    body: { name, role: "engineer", adapterType: "codex_local", adapterConfig: {}, runtimeConfig: {}, ...extras },
  });
}

export async function createIssue(companyId: string, agentId: string, title: string, opts: Record<string, unknown> = {}) {
  return api<Issue>(`/companies/${companyId}/issues`, {
    method: "POST",
    body: { title, description: `${title} description`, status: "todo", priority: "medium", assigneeAgentId: agentId, ...opts },
  });
}

export async function createProject(companyId: string, name: string, opts: Record<string, unknown> = {}) {
  return api<Project>(`/companies/${companyId}/projects`, {
    method: "POST",
    body: { name, description: `${name} description`, status: "active", ...opts },
  });
}

export async function createGoal(companyId: string, title: string, opts: Record<string, unknown> = {}) {
  return api<Goal>(`/companies/${companyId}/goals`, {
    method: "POST",
    body: { title, description: `${title} description`, level: "company", status: "in_progress", ...opts },
  });
}

export async function createRoutine(companyId: string, title: string, assigneeId: string, opts: Record<string, unknown> = {}) {
  return api<Routine>(`/companies/${companyId}/routines`, {
    method: "POST",
    body: { title, description: `${title} description`, assigneeId, status: "active", priority: "medium", ...opts },
  });
}

export async function createApproval(companyId: string, title: string, type: string, opts: Record<string, unknown> = {}) {
  return api<Approval>(`/companies/${companyId}/approvals`, {
    method: "POST",
    body: { title, type, description: `${title} description`, ...opts },
  });
}

export async function createLabel(companyId: string, name: string, color?: string) {
  return api<Label>(`/companies/${companyId}/labels`, {
    method: "POST",
    body: { name, color: color ?? "#3b82f6" },
  });
}

export async function createSecret(companyId: string, name: string, value: string) {
  return api<Secret>(`/companies/${companyId}/secrets`, {
    method: "POST",
    body: { name, value, description: `Secret ${name}` },
  });
}

export async function createBudgetPolicy(companyId: string, scope: string, amount: number) {
  return api<BudgetPolicy>(`/companies/${companyId}/budgets`, {
    method: "POST",
    body: { scope, amount, metric: "billed_cents", window: "calendar_month_utc", warningPct: 80, hardStop: true },
  });
}

export async function createDocument(companyId: string, issueId: string, key: string, title: string, body: string) {
  return api<Document>(`/companies/${companyId}/issues/${issueId}/documents`, {
    method: "POST",
    body: { key, title, body },
  });
}

// ─── Diagnostics ─────────────────────────────────────────────────────
export async function attachFailureDiagnostics(page: Page, testInfo: TestInfo) {
  if (testInfo.status === testInfo.expectedStatus) return;

  await testInfo.attach("failure-screenshot", {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });

  const bodyText = await page.locator("body").innerText().catch((error) => String(error));
  await testInfo.attach("page-text", { body: bodyText, contentType: "text/plain" });

  const uiErrors = await page
    .locator('[role="alert"], [class*="text-destructive"]')
    .allInnerTexts()
    .catch(() => []);
  if (uiErrors.length > 0) {
    await testInfo.attach("ui-errors", { body: uiErrors.join("\n\n"), contentType: "text/plain" });
  }
}
