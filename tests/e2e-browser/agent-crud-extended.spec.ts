import { expect, test } from "@playwright/test";
import {
  resetCompanies,
  createCompany,
  createAgent,
  attachFailureDiagnostics,
  api,
  type Agent,
} from "./helpers";

test.beforeEach(async () => { await resetCompanies(); });
test.afterEach(async ({ page }, testInfo) => { await attachFailureDiagnostics(page, testInfo); });

test("shows agents with different statuses on the filtered views", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E AgentStatus Co ${stamp}`);
  const activeAgent = await createAgent(company.id, `Active Agent ${stamp}`);
  const pausedAgent = await createAgent(company.id, `Paused Agent ${stamp}`);

  // Pause one agent
  await api<void>(`/companies/${company.id}/agents/${pausedAgent.id}/pause`, { method: "POST", body: {} });

  // Active agents page
  await page.goto(`/${company.issuePrefix}/agents/active`);
  await expect(page.getByText(activeAgent.name).first()).toBeVisible();

  // Paused agents page
  await page.goto(`/${company.issuePrefix}/agents/paused`);
  await expect(page.getByText(pausedAgent.name).first()).toBeVisible();
});

test("updates agent role via API and detail page reflects change", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E AgentRole Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Role Agent ${stamp}`, { role: "engineer" });

  // Update role
  await api<Agent>(`/companies/${company.id}/agents/${agent.id}`, {
    method: "PATCH",
    body: { role: "designer" },
  });

  await page.goto(`/${company.issuePrefix}/agents/${agent.urlKey}/dashboard`);
  await expect(page.getByRole("heading", { name: agent.name })).toBeVisible();
  await expect(page.getByText(/designer/i).first()).toBeVisible();
});

test("agent with reportsTo hierarchy shows in agent list", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Hierarchy Co ${stamp}`);
  const manager = await createAgent(company.id, `Manager ${stamp}`, { role: "manager" });
  const engineer = await createAgent(company.id, `Engineer ${stamp}`, { role: "engineer", reportsTo: manager.id });

  await page.goto(`/${company.issuePrefix}/agents/all`);
  await expect(page.getByText(manager.name).first()).toBeVisible();
  await expect(page.getByText(engineer.name).first()).toBeVisible();
});
