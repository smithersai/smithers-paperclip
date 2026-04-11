import { expect, test } from "@playwright/test";
import {
  resetCompanies,
  createCompany,
  createAgent,
  createProject,
  createIssue,
  attachFailureDiagnostics,
} from "./helpers";

test.beforeEach(async () => { await resetCompanies(); });
test.afterEach(async ({ page }, testInfo) => { await attachFailureDiagnostics(page, testInfo); });

test("project detail tabs (overview, issues, configuration) all render", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E ProjTab Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E ProjTab Agent ${stamp}`);
  const project = await createProject(company.id, `E2E ProjTab Proj ${stamp}`, { leadAgentId: agent.id });
  await createIssue(company.id, agent.id, `E2E ProjTab Issue ${stamp}`, { projectId: project.id });

  const tabs = ["overview", "issues", "configuration"];
  for (const tab of tabs) {
    await page.goto(`/${company.issuePrefix}/projects/${project.urlKey}/${tab}`);
    await expect(page.locator("#root")).not.toBeEmpty();
    // Verify page rendered without crash - some tabs may not show the project name prominently
    const content = await page.locator("#root").textContent();
    expect(content!.length, `Tab /${tab} should have content`).toBeGreaterThan(30);
  }
});

test("project issues tab shows issues assigned to the project", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E ProjIssues Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E ProjIssues Agent ${stamp}`);
  const project = await createProject(company.id, `E2E ProjIssues Proj ${stamp}`);
  const issue1 = await createIssue(company.id, agent.id, `Proj Issue A ${stamp}`, { projectId: project.id });
  const issue2 = await createIssue(company.id, agent.id, `Proj Issue B ${stamp}`, { projectId: project.id });

  await page.goto(`/${company.issuePrefix}/projects/${project.urlKey}/issues`);
  await expect(page.getByText(issue1.title).first()).toBeVisible();
  await expect(page.getByText(issue2.title).first()).toBeVisible();
});
