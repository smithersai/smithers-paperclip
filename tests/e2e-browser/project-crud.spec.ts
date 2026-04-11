import { expect, test } from "@playwright/test";
import {
  resetCompanies,
  createCompany,
  createAgent,
  createProject,
  attachFailureDiagnostics,
  api,
  type Project,
} from "./helpers";

test.beforeEach(async () => { await resetCompanies(); });
test.afterEach(async ({ page }, testInfo) => { await attachFailureDiagnostics(page, testInfo); });

test("lists an API-created project and opens project detail", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Project Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Lead ${stamp}`);
  const project = await createProject(company.id, `E2E Project ${stamp}`, { leadAgentId: agent.id });

  await page.goto(`/${company.issuePrefix}/projects`);
  await expect(page.getByText(project.name).first()).toBeVisible();

  await page.getByRole("link", { name: new RegExp(project.name) }).first().click();
  await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/projects/${project.urlKey}`));
  await expect(page.getByText(project.name).first()).toBeVisible();
});

test("creates a project from the UI dialog and verifies via API", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E NewProj Co ${stamp}`);
  const projectName = `UI Project ${stamp}`;

  await page.goto(`/${company.issuePrefix}/projects`);
  await page.getByRole("button", { name: /New Project/i }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();

  await dialog.getByPlaceholder(/name/i).first().fill(projectName);
  await dialog.getByRole("button", { name: /Create/i }).click();

  // Verify the project was created via API
  await expect
    .poll(async () => {
      const projects = await api<Project[]>(`/companies/${company.id}/projects`);
      return projects.some((project) => project.name === projectName);
    })
    .toBe(true);
});
