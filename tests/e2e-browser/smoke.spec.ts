import { expect, test, type Page, type TestInfo } from "@playwright/test";

const API_BASE = "http://localhost:3100/api";

type Company = {
  id: string;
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

test.afterEach(async ({ page }, testInfo) => {
  await attachFailureDiagnostics(page, testInfo);
});

test("loads the real React app with visible content and no crash errors", async ({ page }, testInfo) => {
  await resetCompanies();

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });

  await page.goto("/");
  await expect(page).toHaveURL(/\/onboarding$/);
  await expect(page.locator("#root")).not.toBeEmpty();
  await expect(page.getByText("Create your first company").first()).toBeVisible();
  await expect(page.getByPlaceholder("Acme Corp")).toBeVisible();

  await page.screenshot({
    path: testInfo.outputPath("smoke.png"),
    fullPage: true,
  });

  expect(pageErrors, "uncaught page errors").toEqual([]);
  expect(consoleErrors, "browser console errors").toEqual([]);
});
