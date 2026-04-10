import {
  expect,
  type APIRequestContext,
  type APIResponse,
  type Page,
} from "@playwright/test";

export const APP_BASE_URL = process.env.E2E_BROWSER_BASE_URL ?? "http://localhost:5173";
export const API_BASE_URL = process.env.E2E_BROWSER_API_URL ?? "http://localhost:3100/api";

export type CreatedCompany = {
  id: string;
  name: string;
  issuePrefix: string;
};

export type CreatedAgent = {
  id: string;
  name: string;
  role: string;
  status: string;
  title?: string | null;
  urlKey?: string | null;
};

export type CreatedIssue = {
  id: string;
  title: string;
  identifier?: string | null;
  status?: string;
};

export function uniqueName(prefix: string): string {
  return `${prefix} ${Date.now()} ${Math.random().toString(36).slice(2, 8)}`;
}

export async function resetBrowserState(page: Page): Promise<void> {
  await page.context().clearCookies();
  await page.addInitScript(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function responseData<T>(response: APIResponse): Promise<T> {
  const body = await response.json();
  if (body && typeof body === "object" && "data" in body) {
    return (body as { data: T }).data;
  }
  return body as T;
}

async function responseBodyForMessage(response: APIResponse): Promise<string> {
  return await response.text().catch(() => "<unreadable response body>");
}

function isApiPost(response: APIResponse, pathPattern: RegExp): boolean {
  const url = new URL(response.url());
  return response.request().method() === "POST" && pathPattern.test(url.pathname);
}

export async function expectApiOk(response: APIResponse): Promise<void> {
  expect(response.ok(), await responseBodyForMessage(response)).toBeTruthy();
}

export async function apiData<T>(response: APIResponse): Promise<T> {
  await expectApiOk(response);
  return responseData<T>(response);
}

export async function createCompanyViaApi(
  request: APIRequestContext,
  name = uniqueName("Browser Company"),
): Promise<CreatedCompany> {
  const response = await request.post(`${API_BASE_URL}/companies`, {
    data: { name, description: `Created by browser E2E for ${name}` },
  });
  expect(response.status(), await responseBodyForMessage(response)).toBe(201);

  const company = await responseData<CreatedCompany>(response);
  expect(company.id).toBeTruthy();
  expect(company.name).toBe(name);
  expect(company.issuePrefix).toMatch(/^[A-Z]{3}$/);
  return company;
}

export async function createAgentViaApi(
  request: APIRequestContext,
  company: Pick<CreatedCompany, "id">,
  overrides: Partial<CreatedAgent> & {
    runtimeType?: string;
    adapterType?: string;
    adapterConfig?: Record<string, unknown>;
  } = {},
): Promise<CreatedAgent> {
  const response = await request.post(`${API_BASE_URL}/companies/${company.id}/agents`, {
    data: {
      name: overrides.name ?? uniqueName("Browser Agent"),
      role: overrides.role ?? "engineer",
      title: overrides.title ?? "Browser E2E Agent",
      runtimeType: overrides.runtimeType ?? "claude_local",
      adapterType: overrides.adapterType,
      adapterConfig: overrides.adapterConfig,
    },
  });
  expect(response.status(), await responseBodyForMessage(response)).toBe(201);

  const agent = await responseData<CreatedAgent>(response);
  expect(agent.id).toBeTruthy();
  expect(agent.name).toBe(overrides.name ?? agent.name);
  return agent;
}

export async function createIssueViaApi(
  request: APIRequestContext,
  company: Pick<CreatedCompany, "id">,
  overrides: Partial<CreatedIssue> & {
    description?: string;
    priority?: string;
    agentAssigneeId?: string;
  } = {},
): Promise<CreatedIssue> {
  const title = overrides.title ?? uniqueName("Browser API issue");
  const response = await request.post(`${API_BASE_URL}/companies/${company.id}/issues`, {
    data: {
      title,
      description: overrides.description ?? `Created by browser E2E for ${title}`,
      status: overrides.status ?? "todo",
      priority: overrides.priority ?? "medium",
      agentAssigneeId: overrides.agentAssigneeId,
    },
  });
  expect(response.status(), await responseBodyForMessage(response)).toBe(201);

  const issue = await responseData<CreatedIssue>(response);
  expect(issue.id).toBeTruthy();
  expect(issue.title).toBe(title);
  return issue;
}

export async function expectReactAppLoaded(page: Page): Promise<void> {
  const root = page.locator("#root");
  await expect(root).toBeAttached();
  await expect(root).not.toBeEmpty({ timeout: 15_000 });

  await expect.poll(async () => {
    return root.evaluate((element) => {
      const rootElement = element as HTMLElement;
      const rect = rootElement.getBoundingClientRect();
      return rootElement.childElementCount > 0 &&
        rect.width > 0 &&
        rect.height > 0 &&
        (rootElement.textContent?.trim().length ?? 0) > 0;
    });
  }, { timeout: 15_000 }).toBe(true);
}

export async function openOnboarding(page: Page): Promise<void> {
  await page.goto("/onboarding");

  const companyHeading = page.getByRole("heading", { name: "Name your company" });
  const routeStartButton = page.getByRole("button", {
    name: /^(Start Onboarding|New Company|Add Agent)$/i,
  });
  if (
    !(await companyHeading.isVisible({ timeout: 1_000 }).catch(() => false)) &&
    await routeStartButton.isVisible({ timeout: 1_000 }).catch(() => false)
  ) {
    await routeStartButton.click();
  }

  await expect(companyHeading).toBeVisible();
}

export async function submitCompanyStepThroughOnboarding(
  page: Page,
  name = uniqueName("Browser Company"),
): Promise<CreatedCompany> {
  const createResponse = page.waitForResponse((response) =>
    isApiPost(response, /^\/api\/companies$/),
  );

  await page.getByPlaceholder("Acme Corp").fill(name);
  await page.getByPlaceholder("What is this company trying to achieve?").fill(
    `Mission for ${name}`,
  );
  await page.getByRole("button", { name: "Next" }).click();

  const response = await createResponse;
  expect(response.ok(), await responseBodyForMessage(response)).toBeTruthy();
  const company = await responseData<CreatedCompany>(response);

  expect(company.name).toBe(name);
  expect(company.id).toBeTruthy();
  expect(company.issuePrefix).toMatch(/^[A-Z]{3}$/);

  await expect(page.getByRole("heading", { name: "Create your first agent" })).toBeVisible();
  return company;
}

export async function createCompanyThroughOnboarding(
  page: Page,
  name = uniqueName("Browser Company"),
): Promise<CreatedCompany> {
  await openOnboarding(page);
  return submitCompanyStepThroughOnboarding(page, name);
}

export async function closeOnboarding(page: Page): Promise<void> {
  const closeButton = page.getByRole("button", { name: "Close" }).first();
  if (await closeButton.isVisible({ timeout: 1_000 }).catch(() => false)) {
    await closeButton.click();
  }
  await expect(page.getByRole("heading", { name: "Create your first agent" })).toBeHidden();
}

export async function createCompanyOnly(page: Page, name = uniqueName("Browser Company")) {
  const company = await createCompanyThroughOnboarding(page, name);
  await closeOnboarding(page);
  return company;
}

export async function gotoCompanyPage(
  page: Page,
  company: Pick<CreatedCompany, "issuePrefix">,
  path: string,
): Promise<void> {
  await page.goto(`/${company.issuePrefix}/${path.replace(/^\/+/, "")}`);
}

export function appSidebar(page: Page) {
  return page.locator("aside").first();
}

export async function completeAgentStep(
  page: Page,
  agentName = uniqueName("CEO"),
): Promise<CreatedAgent> {
  await expect(page.getByRole("heading", { name: "Create your first agent" })).toBeVisible();

  let createResponse: APIResponse | null = null;
  const createResponsePromise = page.waitForResponse(
    (response) => isApiPost(response, /^\/api\/companies\/[^/]+\/agents$/),
    { timeout: 60_000 },
  ).then((response) => {
    createResponse = response;
  }).catch(() => null);

  await page.getByPlaceholder("CEO").fill(agentName);
  await page.getByRole("button", { name: "Next" }).click();

  // This is intentionally a real UI/server assertion. If it fails with a
  // visible adapter check or compatibility error, keep the failure so the API
  // and runtime agents can see the exact browser-facing breakage.
  const nextHeading = page.getByRole("heading", { name: "Give it something to do" });
  const visibleError = page.locator("text=/\\[object Object\\]|Failed to create agent|Request failed|Adapter environment|No models|login/i").first();
  await expect.poll(async () => {
    if (await nextHeading.isVisible().catch(() => false)) return "next";

    if (await visibleError.isVisible().catch(() => false)) {
      return `error:${(await visibleError.textContent())?.trim()}`;
    }

    return "waiting";
  }, { timeout: 60_000 }).toBe("next");

  await createResponsePromise;
  expect(createResponse, "agent creation response should be observed").not.toBeNull();

  const response = createResponse!;
  expect(response.ok(), await responseBodyForMessage(response)).toBeTruthy();
  return responseData<CreatedAgent>(response);
}

export async function completeTaskAndLaunch(
  page: Page,
  title = uniqueName("Browser starter task"),
): Promise<CreatedIssue> {
  await expect(page.getByRole("heading", { name: "Give it something to do" })).toBeVisible();
  await page.getByPlaceholder("e.g. Research competitor pricing").fill(title);
  await page.getByPlaceholder("Add more detail about what the agent should do...").fill(
    `Task created by browser E2E for ${title}.`,
  );
  await page.getByRole("button", { name: "Next" }).click();

  await expect(page.getByRole("heading", { name: "Ready to launch" })).toBeVisible();

  const issueResponse = page.waitForResponse(
    (response) => isApiPost(response, /^\/api\/companies\/[^/]+\/issues$/),
    { timeout: 30_000 },
  );
  await page.getByRole("button", { name: "Create & Open Issue" }).click();
  const response = await issueResponse;
  expect(response.ok(), await responseBodyForMessage(response)).toBeTruthy();
  return responseData<CreatedIssue>(response);
}

export function metricCard(page: Page, label: string) {
  return page.locator("a").filter({ has: page.getByText(label, { exact: true }) }).first();
}

export async function expectDashboardRenders(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  await expect(metricCard(page, "Agents Enabled")).toBeVisible();
  await expect(metricCard(page, "Tasks In Progress")).toBeVisible();
  await expect(metricCard(page, "Pending Approvals")).toBeVisible();
}

export async function expectMetricCardValue(
  page: Page,
  label: string,
  value: string,
): Promise<void> {
  const card = metricCard(page, label);
  await expect(card).toBeVisible();
  await expect(card.locator("p").first()).toHaveText(value);
}

export async function createIssueThroughUi(
  page: Page,
  title = uniqueName("Browser UI issue"),
): Promise<CreatedIssue> {
  await page.getByRole("button", { name: /^(New Issue|Create Issue)$/ }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByPlaceholder("Issue title")).toBeVisible();

  const createResponse = page.waitForResponse(
    (response) => isApiPost(response, /^\/api\/companies\/[^/]+\/issues$/),
    { timeout: 30_000 },
  );

  await dialog.getByPlaceholder("Issue title").fill(title);
  await dialog.getByRole("button", { name: "Create Issue" }).click();

  const response = await createResponse;
  expect(response.ok(), await responseBodyForMessage(response)).toBeTruthy();
  const issue = await responseData<CreatedIssue>(response);

  await expect(dialog).toBeHidden();
  await expect(page.getByRole("link", { name: new RegExp(escapeRegExp(title)) }).first()).toBeVisible();
  return issue;
}
