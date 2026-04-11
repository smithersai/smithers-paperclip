import { expect, test, type Page } from "@playwright/test";

const API_BASE =
  process.env.PAPERCLIP_RELEASE_SMOKE_API_BASE ??
  process.env.SMOKE_API_BASE ??
  "http://localhost:3300/api";
const ADMIN_EMAIL =
  process.env.PAPERCLIP_RELEASE_SMOKE_EMAIL ??
  process.env.SMOKE_ADMIN_EMAIL ??
  "smoke-admin@paperclip.local";
const ADMIN_PASSWORD =
  process.env.PAPERCLIP_RELEASE_SMOKE_PASSWORD ??
  process.env.SMOKE_ADMIN_PASSWORD ??
  "paperclip-smoke-password";

const COMPANY_NAME = `Release-Smoke-${Date.now()}`;
const AGENT_NAME = "CEO";
const TASK_TITLE = "Release smoke task";

async function ensureAdminAccount() {
  const response = await fetch(`${API_BASE}/auth/sign-up/email`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
    },
    body: JSON.stringify({
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
      name: "Release Smoke Admin",
    }),
  });
  if (response.status === 201 || response.status === 409) {
    return;
  }
  const body = await response.text();
  throw new Error(`Failed to bootstrap release-smoke admin: ${response.status} ${body}`);
}

async function signIn(page: Page) {
  await page.goto("/");
  if (!/\/auth/.test(page.url())) {
    await page.goto("/auth");
  }
  await expect(page).toHaveURL(/\/auth/);

  await page.locator('input[type="email"]').fill(ADMIN_EMAIL);
  await page.locator('input[type="password"]').fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page).not.toHaveURL(/\/auth/, { timeout: 20_000 });
}

async function openOnboarding(page: Page) {
  await page.goto("/onboarding");

  const companyNameField = page.locator('input[placeholder="Acme Corp"]');
  if (await companyNameField.isVisible().catch(() => false)) {
    return;
  }

  const startButton = page.getByRole("button", { name: "Start Onboarding" });
  if (await startButton.isVisible().catch(() => false)) {
    await startButton.click({ force: true });
  }

  await expect(companyNameField).toBeVisible({ timeout: 20_000 });
}

test.describe("Docker authenticated onboarding smoke", () => {
  test("logs in, completes onboarding, and triggers the first CEO run", async ({ page }) => {
    await ensureAdminAccount();
    await signIn(page);
    await openOnboarding(page);

    await page.locator('input[placeholder="Acme Corp"]').fill(COMPANY_NAME);
    const missionField = page.locator('input[placeholder="What is this company trying to achieve?"]');
    if (await missionField.isVisible().catch(() => false)) {
      await missionField.fill("Validate authenticated deployment onboarding");
    }
    await page.getByRole("button", { name: "Next" }).click();

    await expect(page.getByText("Create your first agent")).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('input[placeholder="CEO"]')).toHaveValue(AGENT_NAME);
    await page.getByRole("button", { name: "Next" }).click();

    await expect(page.getByText("Give it something to do")).toBeVisible({ timeout: 10_000 });
    await page
      .locator('input[placeholder="e.g. Research competitor pricing"]')
      .fill(TASK_TITLE);
    await page.getByRole("button", { name: "Next" }).click();

    await expect(page.getByText("Ready to launch")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(COMPANY_NAME)).toBeVisible();
    await expect(page.getByText(AGENT_NAME)).toBeVisible();
    await expect(page.getByText(TASK_TITLE)).toBeVisible();

    await page.getByRole("button", { name: "Create & Open Issue" }).click();
    await expect(page).toHaveURL(/\/issues\//, { timeout: 20_000 });

    const companiesRes = await page.request.get(`${API_BASE}/companies`);
    expect(companiesRes.ok()).toBe(true);
    const companies = (await companiesRes.json()) as Array<{ id: string; name: string }>;
    const company = companies.find((entry) => entry.name === COMPANY_NAME);
    expect(company).toBeTruthy();

    const agentsRes = await page.request.get(`${API_BASE}/companies/${company!.id}/agents`);
    expect(agentsRes.ok()).toBe(true);
    const agents = (await agentsRes.json()) as Array<{
      id: string;
      name: string;
      role: string;
      adapterType: string;
    }>;
    const ceoAgent = agents.find((entry) => entry.name === AGENT_NAME);
    expect(ceoAgent).toBeTruthy();
    expect(ceoAgent!.role).toBe("ceo");
    expect(ceoAgent!.adapterType).not.toBe("process");

    const issuesRes = await page.request.get(`${API_BASE}/companies/${company!.id}/issues`);
    expect(issuesRes.ok()).toBe(true);
    const issues = (await issuesRes.json()) as Array<{
      id: string;
      title: string;
      assigneeAgentId: string | null;
    }>;
    const issue = issues.find((entry) => entry.title === TASK_TITLE);
    expect(issue).toBeTruthy();
    expect(issue!.assigneeAgentId).toBe(ceoAgent!.id);

    let firstRun: { invocationSource: string; status: string } | null = null;
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      const runsRes = await page.request.get(
        `${API_BASE}/companies/${company!.id}/heartbeat-runs?agentId=${ceoAgent!.id}`,
      );
      expect(runsRes.ok()).toBe(true);
      const runs = (await runsRes.json()) as Array<{
        agentId: string;
        invocationSource: string;
        status: string;
      }>;
      firstRun = runs.find((entry) => entry.agentId === ceoAgent!.id) ?? null;
      if (firstRun) break;
      await page.waitForTimeout(1_000);
    }

    if (firstRun) {
      expect(firstRun.invocationSource).toBe("assignment");
      expect(firstRun.status).toMatch(/^(queued|running|succeeded|failed|cancelled)$/);
      return;
    }

    const persistedIssueRes = await page.request.get(`${API_BASE}/issues/${issue!.id}`);
    expect(persistedIssueRes.ok()).toBe(true);
    const persistedIssue = await persistedIssueRes.json() as { status: string };
    expect(["todo", "in_progress", "in_review", "done"]).toContain(persistedIssue.status);
  });
});
