import { expect, test, type Page, type TestInfo } from "@playwright/test";

const API_BASE = "http://localhost:3100/api";

type Company = {
  id: string;
  name: string;
  issuePrefix: string;
};

type Agent = {
  id: string;
  name: string;
};

async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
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

async function resetCompanies() {
  const companies = await api<Company[]>("/companies");
  for (const company of companies) {
    await api<void>(`/companies/${company.id}`, { method: "DELETE" });
  }
}

async function createCompany(name: string) {
  return api<Company>("/companies", {
    method: "POST",
    body: { name },
  });
}

async function createAgent(companyId: string, name: string) {
  return api<Agent>(`/companies/${companyId}/agents`, {
    method: "POST",
    body: {
      name,
      role: "engineer",
      adapterType: "codex_local",
      adapterConfig: {},
      runtimeConfig: {},
    },
  });
}

async function createIssue(companyId: string, agentId: string, title: string, status: string) {
  await api(`/companies/${companyId}/issues`, {
    method: "POST",
    body: {
      title,
      description: `${title} description`,
      status,
      priority: "medium",
      assigneeAgentId: agentId,
    },
  });
}

async function attachFailureDiagnostics(page: Page, testInfo: TestInfo) {
  if (testInfo.status === testInfo.expectedStatus) return;

  await testInfo.attach("failure-screenshot", {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });

  const bodyText = await page.locator("body").innerText().catch((error) => String(error));
  await testInfo.attach("page-text", {
    body: bodyText,
    contentType: "text/plain",
  });

  const uiErrors = await page
    .locator('[role="alert"], [class*="text-destructive"]')
    .allInnerTexts()
    .catch(() => []);
  if (uiErrors.length > 0) {
    await testInfo.attach("ui-errors", {
      body: uiErrors.join("\n\n"),
      contentType: "text/plain",
    });
  }
}

test.beforeEach(async () => {
  await resetCompanies();
});

test.afterEach(async ({ page }, testInfo) => {
  await attachFailureDiagnostics(page, testInfo);
});

test("renders dashboard sections and counts for API-created data", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Dashboard Company ${stamp}`);
  const agent = await createAgent(company.id, `E2E Dashboard Agent ${stamp}`);
  await createIssue(company.id, agent.id, `E2E Dashboard Todo ${stamp}`, "todo");
  await createIssue(company.id, agent.id, `E2E Dashboard Progress ${stamp}`, "in_progress");
  await createIssue(company.id, agent.id, `E2E Dashboard Done ${stamp}`, "done");

  await page.goto(`/${company.issuePrefix}/dashboard`);
  await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/dashboard$`));
  await expect(page.getByText("DASHBOARD")).toBeVisible();

  const agentsCard = page.locator("a", { hasText: "Agents Enabled" });
  await expect(agentsCard).toBeVisible();
  await expect(agentsCard.getByText("1", { exact: true })).toBeVisible();

  const tasksCard = page.locator("a", { hasText: "Tasks In Progress" });
  await expect(tasksCard).toBeVisible();
  await expect(tasksCard.getByText("1", { exact: true })).toBeVisible();
  await expect(tasksCard.getByText("2 open")).toBeVisible();

  await expect(page.getByText("RECENT TASKS")).toBeVisible();
  await expect(page.getByText(`E2E Dashboard Todo ${stamp}`)).toBeVisible();
  await expect(page.getByText(`E2E Dashboard Progress ${stamp}`)).toBeVisible();
  await expect(page.getByText(agent.name).first()).toBeVisible();
});
