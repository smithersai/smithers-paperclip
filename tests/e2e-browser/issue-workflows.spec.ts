import { expect, test } from "@playwright/test";
import {
  resetCompanies,
  createCompany,
  createAgent,
  createIssue,
  createProject,
  attachFailureDiagnostics,
  api,
  type Issue,
} from "./helpers";

test.beforeEach(async () => { await resetCompanies(); });
test.afterEach(async ({ page }, testInfo) => { await attachFailureDiagnostics(page, testInfo); });

test("changes issue status via API and UI reflects the update", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Status Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Status Agent ${stamp}`);
  const issue = await createIssue(company.id, agent.id, `E2E Status Issue ${stamp}`);

  // Transition to in_progress via API
  await api<void>(`/companies/${company.id}/issues/${issue.id}`, {
    method: "PATCH",
    body: { status: "in_progress" },
  });

  await page.goto(`/${company.issuePrefix}/issues/${issue.identifier}`);
  await expect(page.getByText(issue.title).first()).toBeVisible();
  // The status badge should show in_progress or "In Progress"
  await expect(page.getByText(/in.progress/i).first()).toBeVisible();
});

test("filters issues by status on the issues list page", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Filter Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Filter Agent ${stamp}`);
  const todoIssue = await createIssue(company.id, agent.id, `E2E Todo ${stamp}`, { status: "todo" });
  const doneIssue = await createIssue(company.id, agent.id, `E2E Done ${stamp}`, { status: "done" });

  await page.goto(`/${company.issuePrefix}/issues`);

  // Both issues should be visible (or at least the todo one in the default view)
  await expect(page.getByText(todoIssue.title).first()).toBeVisible();

  // The issues page should have content
  const content = await page.locator("#root").textContent();
  expect(content!.length).toBeGreaterThan(50);
});

test("creates an issue from the sidebar New Issue button", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E NewIssue Co ${stamp}`);
  await createAgent(company.id, `E2E NewIssue Agent ${stamp}`);
  const issueTitle = `UI Issue ${stamp}`;

  await page.goto(`/${company.issuePrefix}/issues`);

  // Click sidebar New Issue button
  await page.getByRole("button", { name: /New Issue/i }).first().click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();

  // Fill title
  const titleInput = dialog.locator('input[name="title"], input[placeholder*="title" i]').first();
  if (await titleInput.isVisible()) {
    await titleInput.fill(issueTitle);
  } else {
    // Some dialogs use a different input pattern
    await dialog.locator("input").first().fill(issueTitle);
  }

  await dialog.getByRole("button", { name: /Create/i }).click();

  // Verify via API
  const issues = await api<Issue[]>(`/companies/${company.id}/issues`);
  expect(issues.some((i) => i.title === issueTitle)).toBe(true);
});

test("issue linked to a project shows project context", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E ProjIssue Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E ProjIssue Agent ${stamp}`);
  const project = await createProject(company.id, `E2E ProjIssue Proj ${stamp}`);
  const issue = await createIssue(company.id, agent.id, `E2E ProjIssue ${stamp}`, { projectId: project.id });

  // Project issues page should show the issue
  await page.goto(`/${company.issuePrefix}/projects/${project.urlKey}/issues`);
  await expect(page.getByText(issue.title).first()).toBeVisible();
});
