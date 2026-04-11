import { expect, test, type Page, type TestInfo } from "@playwright/test";

const API_BASE = "http://localhost:3100/api";

type Company = {
  id: string;
  name: string;
  issuePrefix: string;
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
    body: { name, description: "Created by the browser E2E suite." },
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

test("shows an API-created company and opens company settings", async ({ page }) => {
  const company = await createCompany(`E2E Company ${Date.now()}`);

  await page.goto("/companies");
  await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/companies$`));
  await expect(page.getByRole("heading", { name: company.name })).toBeVisible();
  await expect(page.getByText("0 agents")).toBeVisible();
  await expect(page.getByText("0 issues")).toBeVisible();

  await page.goto(`/${company.issuePrefix}/company/settings`);
  await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/company/settings$`));
  await expect(page.getByRole("heading", { name: "Company Settings" })).toBeVisible();
  await expect(page.getByDisplayValue(company.name)).toBeVisible();
});
