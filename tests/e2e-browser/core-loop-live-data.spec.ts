import { expect, test } from "@playwright/test";
import {
  api,
  attachFailureDiagnostics,
  resetCompanies,
  type Agent,
  type Company,
  type Issue,
  type IssueComment,
} from "./helpers";

test.beforeEach(async () => {
  await resetCompanies();
});

test.afterEach(async ({ page }, testInfo) => {
  await attachFailureDiagnostics(page, testInfo);
});

test("creates company, agent, issue, comment, and edits issue title from the UI", async ({ page }) => {
  const stamp = Date.now();
  const companyName = `E2E Core Loop Co ${stamp}`;
  const agentName = `E2E Core Loop Agent ${stamp}`;
  const issueTitle = `E2E Core Loop Issue ${stamp}`;
  const updatedIssueTitle = `${issueTitle} Updated`;
  const commentBody = `E2E comment ${stamp}`;

  await page.goto("/");
  await expect(page).toHaveURL(/\/onboarding$/);
  await page.getByPlaceholder("Acme Corp").fill(companyName);
  await page.getByPlaceholder("What is this company trying to achieve?").fill(
    "Validate the copied Paperclip UI core loop against live data.",
  );
  await page.getByRole("button", { name: /^Next$/ }).click();
  await expect(page.getByText("Create your first agent")).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();

  const companies = await api<Company[]>("/companies");
  const company = companies.find((entry) => entry.name === companyName);
  expect(company, "company should be created from onboarding UI").toBeTruthy();
  if (!company) return;

  await page.goto(`/${company.issuePrefix}/agents/new`);
  await page.getByPlaceholder("Agent name").fill(agentName);
  await page.getByRole("button", { name: /Create agent/i }).click();
  await expect(page.getByRole("heading", { name: agentName })).toBeVisible();

  const agents = await api<Agent[]>(`/companies/${company.id}/agents`);
  const agent = agents.find((entry) => entry.name === agentName);
  expect(agent, "agent should be created from UI").toBeTruthy();

  await page.goto(`/${company.issuePrefix}/issues`);
  await page.getByRole("button", { name: /New Issue/i }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByPlaceholder("Issue title").fill(issueTitle);
  await dialog.getByRole("button", { name: /Create/i }).click();
  await expect(page.getByText(issueTitle).first()).toBeVisible();

  await page.getByRole("link", { name: new RegExp(issueTitle) }).first().click();
  await expect(page.getByRole("heading", { name: issueTitle }).first()).toBeVisible();

  const composer = page.locator('[data-testid="issue-chat-composer"] [contenteditable="true"]').first();
  await expect(composer).toBeVisible();
  await composer.fill(commentBody);
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText(commentBody)).toBeVisible();

  await page.getByRole("heading", { name: issueTitle }).first().click();
  const titleEditor = page.locator("textarea").first();
  await expect(titleEditor).toBeVisible();
  await titleEditor.fill(updatedIssueTitle);
  await titleEditor.press("Enter");
  await expect(page.getByRole("heading", { name: updatedIssueTitle }).first()).toBeVisible();

  const issues = await api<Issue[]>(`/companies/${company.id}/issues`);
  const updatedIssue = issues.find((entry) => entry.title === updatedIssueTitle);
  expect(updatedIssue, "issue title should be edited from UI").toBeTruthy();
  if (!updatedIssue) return;

  const comments = await api<IssueComment[]>(`/issues/${updatedIssue.id}/comments`);
  expect(comments.some((comment) => comment.body === commentBody)).toBe(true);
});
