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
  urlKey: string;
  role: string;
  status: string;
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

test("lists an API-created agent and opens agent detail", async ({ page }) => {
  const company = await createCompany(`E2E Agent Company ${Date.now()}`);
  const agent = await createAgent(company.id, `E2E Agent ${Date.now()}`);

  await page.goto("/agents");
  await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/agents/all$`));
  await expect(page.getByText(agent.name).first()).toBeVisible();

  await page.getByRole("link", { name: new RegExp(agent.name) }).first().click();

  await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/agents/${agent.urlKey}/dashboard$`));
  await expect(page.getByRole("heading", { name: agent.name })).toBeVisible();
  await expect(page.getByText("Engineer").first()).toBeVisible();
  await expect(page.getByText(agent.status).first()).toBeVisible();
  await expect(page.getByRole("tab", { name: "Dashboard" })).toBeVisible();
});
