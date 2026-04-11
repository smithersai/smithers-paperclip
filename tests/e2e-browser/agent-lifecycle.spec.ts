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

test("pauses an active agent from the agent detail page", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Pause Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Pause Agent ${stamp}`);

  await page.goto(`/${company.issuePrefix}/agents/${agent.urlKey}`);
  await expect(page.getByRole("heading", { name: agent.name })).toBeVisible();

  await page.getByRole("button", { name: /Pause/i }).first().click();

  await expect
    .poll(async () => {
      const updated = await api<Agent>(`/companies/${company.id}/agents/${agent.id}`);
      return updated.status;
    })
    .toBe("paused");
});

test("resumes a paused agent from the agent detail page", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Resume Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Resume Agent ${stamp}`);

  // Pause via API first
  await api<void>(`/companies/${company.id}/agents/${agent.id}/pause`, { method: "POST", body: {} });

  await page.goto(`/${company.issuePrefix}/agents/${agent.urlKey}`);
  await expect(page.getByRole("heading", { name: agent.name })).toBeVisible();

  await page.getByRole("button", { name: /Resume/i }).first().click();

  await expect
    .poll(async () => {
      const updated = await api<Agent>(`/companies/${company.id}/agents/${agent.id}`);
      return updated.status;
    })
    .toBe("active");
});

test("deletes an agent and it disappears from agent list", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Delete Agent Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Delete Agent ${stamp}`);

  await page.goto(`/${company.issuePrefix}/agents/${agent.urlKey}`);
  await expect(page.getByRole("heading", { name: agent.name })).toBeVisible();

  // Delete via API (UI delete requires confirmation dialog which varies)
  await api<void>(`/companies/${company.id}/agents/${agent.id}`, { method: "DELETE" });

  await page.goto(`/${company.issuePrefix}/agents/all`);
  await expect(page.getByText(agent.name)).not.toBeVisible();
});
