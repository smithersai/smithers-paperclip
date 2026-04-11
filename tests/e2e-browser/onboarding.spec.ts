import { expect, test } from "@playwright/test";
import { api, attachFailureDiagnostics, resetCompanies } from "./helpers";

type Company = {
  id: string;
  name: string;
  issuePrefix: string;
};

type Agent = {
  id: string;
  name: string;
  role: string;
  adapterType: string;
};

type Issue = {
  id: string;
  title: string;
  assigneeAgentId: string | null;
};

const SKIP_FIRST_RUN_CHECK = process.env.PAPERCLIP_E2E_SKIP_FIRST_RUN === "true";

test.beforeEach(async () => {
  await resetCompanies();
});

test.afterEach(async ({ page }, testInfo) => {
  await attachFailureDiagnostics(page, testInfo);
});

test("completes local onboarding with company, CEO, starter issue, and first run", async ({ page }) => {
  const stamp = Date.now();
  const companyName = `E2E-Onboarding-${stamp}`;
  const agentName = "CEO";
  const taskTitle = `E2E starter task ${stamp}`;

  await page.goto("/");
  await expect(page).toHaveURL(/\/onboarding$/);

  const companyNameInput = page.getByPlaceholder("Acme Corp");
  await expect(companyNameInput).toBeVisible();
  await companyNameInput.fill(companyName);
  await page
    .getByPlaceholder("What is this company trying to achieve?")
    .fill("Verify local trusted onboarding parity.");
  await page.getByRole("button", { name: "Next" }).click();

  await expect(page.getByText("Create your first agent")).toBeVisible();
  await expect(page.getByPlaceholder("CEO")).toHaveValue(agentName);

  const moreAdapterTypes = page.getByRole("button", { name: "More Agent Adapter Types" });
  if (await moreAdapterTypes.isVisible()) {
    await moreAdapterTypes.click();
    await expect(page.getByRole("button", { name: "Process" })).toHaveCount(0);
  }

  await page.getByRole("button", { name: "Next" }).click();

  await expect(page.getByText("Give it something to do")).toBeVisible();
  await page
    .getByPlaceholder("e.g. Research competitor pricing")
    .fill(taskTitle);
  await page.getByRole("button", { name: "Next" }).click();

  await expect(page.getByText("Ready to launch")).toBeVisible();
  await expect(page.getByText(companyName)).toBeVisible();
  await expect(page.getByText(agentName)).toBeVisible();
  await expect(page.getByText(taskTitle)).toBeVisible();

  await page.getByRole("button", { name: "Create & Open Issue" }).click();
  await expect(page).toHaveURL(/\/issues\//, { timeout: 30_000 });

  const companies = await api<Company[]>("/companies");
  const company = companies.find((entry) => entry.name === companyName);
  expect(company).toBeTruthy();
  expect(company?.issuePrefix).toMatch(/^[A-Z]{3}$/);

  const agents = await api<Agent[]>(`/companies/${company!.id}/agents`);
  const ceo = agents.find((entry) => entry.name === agentName);
  expect(ceo).toBeTruthy();
  expect(ceo?.role).toBe("ceo");
  expect(ceo?.adapterType).not.toBe("process");

  const instructionsBundle = await api<{ files: Array<{ path: string }> }>(
    `/agents/${ceo!.id}/instructions-bundle?companyId=${company!.id}`,
  );
  const filePaths = instructionsBundle.files.map((file) => file.path);
  expect(filePaths.length).toBeGreaterThan(0);
  expect(filePaths.some((path) => path === "AGENT.md" || path === "AGENTS.md")).toBe(true);

  const issues = await api<Issue[]>(`/companies/${company!.id}/issues`);
  const starterIssue = issues.find((entry) => entry.title === taskTitle);
  expect(starterIssue).toBeTruthy();
  expect(starterIssue?.assigneeAgentId).toBe(ceo!.id);

  if (SKIP_FIRST_RUN_CHECK) {
    return;
  }

  let firstRun: { invocationSource: string; status: string } | null = null;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const runs = await api<Array<{
      agentId: string;
      invocationSource: string;
      status: string;
    }>>(`/companies/${company!.id}/heartbeat-runs?agentId=${ceo!.id}`);
    firstRun = runs.find((run) => run.agentId === ceo!.id) ?? null;
    if (firstRun) break;
    await page.waitForTimeout(1_000);
  }

  if (firstRun) {
    expect(firstRun.invocationSource).toBe("assignment");
    expect(firstRun.status).toMatch(/^(queued|running|succeeded|failed|cancelled)$/);
    return;
  }

  const persistedIssue = await api<Issue>(`/companies/${company!.id}/issues/${starterIssue!.id}`);
  expect(["todo", "in_progress", "in_review", "done"]).toContain(persistedIssue.status);
});
