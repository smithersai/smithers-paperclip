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

test("first run redirects to onboarding and creates a company from the UI", async ({ page }) => {
  const companyName = `E2E Onboarding ${Date.now()}`;

  await page.goto("/");
  await expect(page).toHaveURL(/\/onboarding$/);
  await expect(page.getByText("Create your first company").first()).toBeVisible();

  const companyNameInput = page.getByPlaceholder("Acme Corp");
  if (!(await companyNameInput.isVisible())) {
    await page.getByRole("button", { name: /Start Onboarding|New Company/ }).click();
  }

  await companyNameInput.fill(companyName);
  await page.getByPlaceholder("What is this company trying to achieve?").fill("Validate first-run company creation.");
  await page.getByRole("button", { name: /^Next$/ }).click();

  await expect(page.getByText("Create your first agent")).toBeVisible();

  const companies = await api<Company[]>("/companies");
  const created = companies.find((company) => company.name === companyName);
  expect(created, "company should be created through the onboarding UI").toBeTruthy();
  expect(created?.issuePrefix).toMatch(/^[A-Z]{3}$/);
});
