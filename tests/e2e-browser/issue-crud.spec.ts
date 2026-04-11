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
};

type Issue = {
  id: string;
  title: string;
  description: string | null;
  identifier: string;
};

type IssueComment = {
  id: string;
  body: string;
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

async function createIssue(companyId: string, agentId: string, title: string, description: string) {
  return api<Issue>(`/companies/${companyId}/issues`, {
    method: "POST",
    body: {
      title,
      description,
      status: "todo",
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

test("lists an API-created issue, opens detail, and adds a UI comment", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Issue Company ${stamp}`);
  const agent = await createAgent(company.id, `E2E Issue Agent ${stamp}`);
  const issue = await createIssue(
    company.id,
    agent.id,
    `E2E Issue ${stamp}`,
    `Issue detail body ${stamp}`,
  );
  const commentBody = `UI comment ${stamp}`;

  await page.goto("/issues");
  await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/issues$`));
  await expect(page.getByText(issue.title)).toBeVisible();

  await page.getByRole("link", { name: new RegExp(issue.title) }).click();

  await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/issues/${issue.identifier}$`));
  await expect(page.getByRole("heading", { name: issue.title })).toBeVisible();
  await expect(page.getByText(issue.description!)).toBeVisible();

  const composer = page.locator('[data-testid="issue-chat-composer"] [contenteditable="true"]').first();
  await expect(composer).toBeVisible();
  await composer.fill(commentBody);

  const sendButton = page.getByRole("button", { name: "Send" });
  await expect(sendButton).toBeEnabled();
  await sendButton.click();

  await expect(page.getByText(commentBody)).toBeVisible();

  const comments = await api<IssueComment[]>(`/issues/${issue.id}/comments`);
  expect(comments.some((comment) => comment.body === commentBody)).toBe(true);
});
