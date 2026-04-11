import {
  expect,
  request as playwrightRequest,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { attachFailureDiagnostics } from "./helpers";

const API_BASE = process.env.PAPERCLIP_E2E_API_BASE ?? "http://localhost:3100/api";
const UI_BASE = process.env.PAPERCLIP_E2E_UI_BASE ?? "http://localhost:5173";
const DEFAULT_PASSWORD = "AuthPassw0rd!";

type Credentials = {
  name: string;
  email: string;
  password: string;
};

type AuthPayload = {
  user: {
    id: string;
    email: string;
    name: string;
    isInstanceAdmin?: boolean;
  };
};

type SessionPayload = {
  session: {
    id: string;
    userId: string;
  };
  user: {
    id: string;
    email: string | null;
    name: string | null;
  };
};

type HealthPayload = {
  deploymentMode?: "local_trusted" | "authenticated";
};

type Company = {
  id: string;
  name: string;
  issuePrefix: string;
};

type Invite = {
  id: string;
  token: string;
  inviteUrl: string;
  expiresAt: number;
};

type JoinRequest = {
  id: string;
  companyId: string;
  status: "pending_approval" | "approved" | "rejected";
};

type Agent = {
  id: string;
  name: string;
  urlKey: string;
  permissions?: {
    canCreateAgents?: boolean;
  } | null;
};

type ApiResult<T> = {
  status: number;
  text: string;
  json: T | null;
};

let bootstrapAdmin: {
  credentials: Credentials;
  signUp: AuthPayload;
} | null = null;

function uniqueSuffix() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function makeCredentials(label: string): Credentials {
  const suffix = uniqueSuffix();
  return {
    name: `${label}-${suffix}`,
    email: `${label}-${suffix}@example.com`.toLowerCase(),
    password: DEFAULT_PASSWORD,
  };
}

function requireBootstrapAdmin() {
  if (!bootstrapAdmin) {
    throw new Error("Bootstrap admin not initialized");
  }
  return bootstrapAdmin;
}

async function requestJson<T>(
  requestContext: APIRequestContext,
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<ApiResult<T>> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = {
    origin: UI_BASE,
    referer: `${UI_BASE}/`,
  };
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  const response = await requestContext.fetch(`${API_BASE}${path}`, {
    method,
    headers,
    data: options.body === undefined ? undefined : JSON.stringify(options.body),
  });

  const text = await response.text();
  let json: T | null = null;
  if (text) {
    try {
      json = JSON.parse(text) as T;
    } catch {
      json = null;
    }
  }

  return {
    status: response.status(),
    text,
    json,
  };
}

async function api<T>(
  requestContext: APIRequestContext,
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const result = await requestJson<T>(requestContext, path, options);
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`${options.method ?? "GET"} ${path} failed (${result.status}): ${result.text}`);
  }
  return result.json as T;
}

async function signUpByApi(requestContext: APIRequestContext, credentials: Credentials) {
  return api<AuthPayload>(requestContext, "/auth/sign-up/email", {
    method: "POST",
    body: {
      name: credentials.name,
      email: credentials.email,
      password: credentials.password,
    },
  });
}

async function signInByApi(requestContext: APIRequestContext, credentials: Credentials) {
  return api<AuthPayload>(requestContext, "/auth/sign-in/email", {
    method: "POST",
    body: {
      email: credentials.email,
      password: credentials.password,
    },
  });
}

async function signOutByApi(requestContext: APIRequestContext) {
  await api<{ signedOut: boolean }>(requestContext, "/auth/sign-out", {
    method: "POST",
    body: {},
  });
}

async function createCompany(requestContext: APIRequestContext, name: string) {
  return api<Company>(requestContext, "/companies", {
    method: "POST",
    body: { name },
  });
}

async function deleteAllCompanies(requestContext: APIRequestContext) {
  const companies = await api<Company[]>(requestContext, "/companies");
  for (const company of companies) {
    await api<void>(requestContext, `/companies/${company.id}`, { method: "DELETE" });
  }
}

async function createInvite(requestContext: APIRequestContext, companyId: string) {
  return api<Invite>(requestContext, `/companies/${companyId}/invites`, {
    method: "POST",
    body: {
      allowedJoinTypes: "human",
      message: "Join this company from the invite onboarding flow",
    },
  });
}

async function signInThroughUi(page: Page, credentials: Credentials, nextPath = "/") {
  await page.goto(`/auth?next=${encodeURIComponent(nextPath)}`);
  await page.getByLabel("Email").fill(credentials.email);
  await page.getByLabel("Password").fill(credentials.password);
  await page.getByRole("button", { name: "Sign In" }).click();
}

async function submitHumanJoinRequestViaInvite(
  browser: Browser,
  token: string,
  label: string,
): Promise<{
  context: BrowserContext;
  page: Page;
  credentials: Credentials;
  joinRequestId: string;
}> {
  const credentials = makeCredentials(label);
  const context = await browser.newContext();
  const page = await context.newPage();

  const signUpResult = await requestJson<AuthPayload>(context.request, "/auth/sign-up/email", {
    method: "POST",
    body: {
      name: credentials.name,
      email: credentials.email,
      password: credentials.password,
    },
  });
  if (signUpResult.status !== 201) {
    throw new Error(`Invite requester sign-up failed (${signUpResult.status}): ${signUpResult.text}`);
  }

  await page.goto(`/invite/${token}`);
  await expect(page.getByRole("button", { name: "Submit join request" })).toBeEnabled();

  const acceptResponsePromise = page.waitForResponse((response) => {
    return response.request().method() === "POST" && response.url().includes(`/api/invites/${token}/accept`);
  });

  await page.getByRole("button", { name: "Submit join request" }).click();
  const acceptResponse = await acceptResponsePromise;
  const payload = (await acceptResponse.json()) as { id?: string };

  expect(payload.id).toBeTruthy();
  await expect(page.getByText("Join request submitted")).toBeVisible();

  return {
    context,
    page,
    credentials,
    joinRequestId: String(payload.id),
  };
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ request }) => {
  const credentials = makeCredentials("bootstrap-admin");
  const signUp = await signUpByApi(request, credentials);
  bootstrapAdmin = { credentials, signUp };
});

test.beforeEach(async ({ request }) => {
  const bootstrap = requireBootstrapAdmin();
  const adminApi = await playwrightRequest.newContext();

  try {
    await signInByApi(adminApi, bootstrap.credentials);
    await deleteAllCompanies(adminApi);
  } finally {
    await adminApi.dispose();
  }
});

test.afterEach(async ({ page }, testInfo) => {
  await attachFailureDiagnostics(page, testInfo);
});

test("1. sign-in flow authenticates and lands on dashboard", async ({ page }) => {
  const bootstrap = requireBootstrapAdmin();
  const adminApi = await playwrightRequest.newContext();

  try {
    await signInByApi(adminApi, bootstrap.credentials);
    const company = await createCompany(adminApi, `E2E Sign In ${uniqueSuffix()}`);
    await signOutByApi(adminApi);

    const health = await api<HealthPayload>(adminApi, "/health");
    expect(health.deploymentMode).toBe("authenticated");

    await signInThroughUi(page, bootstrap.credentials, `/${company.issuePrefix}/dashboard`);

    await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/dashboard$`));
    await expect(page.locator("#root")).not.toBeEmpty();

    const session = await api<SessionPayload>(page.request, "/auth/get-session");
    expect(session.user.email).toBe(bootstrap.credentials.email);
  } finally {
    await adminApi.dispose();
  }
});

test("2. invalid credentials are rejected and do not redirect", async ({ page }) => {
  const bootstrap = requireBootstrapAdmin();

  await page.goto("/auth");
  await page.getByLabel("Email").fill(bootstrap.credentials.email);
  await page.getByLabel("Password").fill("wrong-password");
  await page.getByRole("button", { name: "Sign In" }).click();

  await expect(page.getByText("Invalid email or password")).toBeVisible();
  await expect(page).toHaveURL(/\/auth/);

  const sessionResult = await requestJson<SessionPayload>(page.request, "/auth/get-session");
  expect(sessionResult.status).toBe(401);
});

test("3. invite-based onboarding creates a pending join request with a valid TTL invite", async ({ browser }) => {
  const bootstrap = requireBootstrapAdmin();
  const adminApi = await playwrightRequest.newContext();
  let requester: Awaited<ReturnType<typeof submitHumanJoinRequestViaInvite>> | null = null;

  try {
    await signInByApi(adminApi, bootstrap.credentials);
    const company = await createCompany(adminApi, `E2E Invite Onboarding ${uniqueSuffix()}`);
    const invite = await createInvite(adminApi, company.id);

    expect(invite.inviteUrl).toBe(`/invite/${invite.token}`);
    expect(invite.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));

    requester = await submitHumanJoinRequestViaInvite(browser, invite.token, "invite-onboarding-user");

    await expect
      .poll(async () => {
        const pending = await api<JoinRequest[]>(
          adminApi,
          `/companies/${company.id}/join-requests?status=pending_approval`,
        );
        return pending.some((entry) => entry.id === requester?.joinRequestId);
      })
      .toBe(true);
  } finally {
    if (requester) void requester.context.close().catch(() => {});
    await adminApi.dispose();
  }
});

test("4. company join request approval allows requester to access the company", async ({ browser, page }) => {
  const bootstrap = requireBootstrapAdmin();
  const adminApi = await playwrightRequest.newContext();
  let requester: Awaited<ReturnType<typeof submitHumanJoinRequestViaInvite>> | null = null;

  try {
    await signInByApi(adminApi, bootstrap.credentials);
    const company = await createCompany(adminApi, `E2E Join Approve ${uniqueSuffix()}`);
    const invite = await createInvite(adminApi, company.id);

    requester = await submitHumanJoinRequestViaInvite(browser, invite.token, "join-approval-user");

    await signInThroughUi(page, bootstrap.credentials, `/${company.issuePrefix}/inbox/all`);
    await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/inbox/all$`));
    await expect(page.getByText("Human join request")).toBeVisible();

    await page.getByRole("button", { name: "Approve" }).first().click();

    await expect
      .poll(async () => {
        const approved = await api<JoinRequest[]>(
          adminApi,
          `/companies/${company.id}/join-requests?status=approved`,
        );
        return approved.some((entry) => entry.id === requester?.joinRequestId);
      })
      .toBe(true);

    const requesterCompanies = await api<Company[]>(requester.context.request, "/companies");
    expect(requesterCompanies.some((entry) => entry.id === company.id)).toBe(true);
  } finally {
    if (requester) void requester.context.close().catch(() => {});
    await adminApi.dispose();
  }
});

test("5. company join rejection keeps requester blocked and surfaces no company access", async ({ browser, page }) => {
  const bootstrap = requireBootstrapAdmin();
  const adminApi = await playwrightRequest.newContext();
  let requester: Awaited<ReturnType<typeof submitHumanJoinRequestViaInvite>> | null = null;

  try {
    await signInByApi(adminApi, bootstrap.credentials);
    const company = await createCompany(adminApi, `E2E Join Reject ${uniqueSuffix()}`);
    const invite = await createInvite(adminApi, company.id);

    requester = await submitHumanJoinRequestViaInvite(browser, invite.token, "join-rejection-user");

    await signInThroughUi(page, bootstrap.credentials, `/${company.issuePrefix}/inbox/all`);
    await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/inbox/all$`));
    await expect(page.getByText("Human join request")).toBeVisible();

    await page.getByRole("button", { name: "Reject" }).first().click();

    await expect
      .poll(async () => {
        const rejected = await api<JoinRequest[]>(
          adminApi,
          `/companies/${company.id}/join-requests?status=rejected`,
        );
        return rejected.some((entry) => entry.id === requester?.joinRequestId);
      })
      .toBe(true);

    const requesterCompanies = await api<Company[]>(requester.context.request, "/companies");
    expect(requesterCompanies.some((entry) => entry.id === company.id)).toBe(false);

    await requester.page.goto("/");
    await expect(requester.page).toHaveURL(/\/onboarding$/);
    await expect(requester.page.getByText("Create your first company")).toBeVisible();
  } finally {
    if (requester) void requester.context.close().catch(() => {});
    await adminApi.dispose();
  }
});

test("6. permission management grants and revokes agent permissions in UI", async ({ page }) => {
  const bootstrap = requireBootstrapAdmin();
  const adminApi = await playwrightRequest.newContext();

  try {
    await signInByApi(adminApi, bootstrap.credentials);
    const company = await createCompany(adminApi, `E2E Permission Management ${uniqueSuffix()}`);
    const agent = await api<Agent>(adminApi, `/companies/${company.id}/agents`, {
      method: "POST",
      body: {
        name: `Permission Agent ${uniqueSuffix()}`,
        role: "engineer",
        capabilities: "permission-management",
        adapterType: "codex_local",
        adapterConfig: {},
        runtimeConfig: {},
      },
    });

    // Sign in and land on dashboard first to ensure React app is fully initialized.
    await signInThroughUi(page, bootstrap.credentials, `/${company.issuePrefix}/dashboard`);
    await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/dashboard$`));
    await expect(page.locator("#root")).not.toBeEmpty();

    // Navigate to agent configuration page.
    await page.goto(`/${company.issuePrefix}/agents/${agent.id}/configuration`);
    await expect(page.getByText("Can create new agents")).toBeVisible();

    const createAgentsToggle = page.locator(
      "xpath=//div[normalize-space()='Can create new agents']/parent::div/following-sibling::button[@role='switch']",
    );

    await expect(createAgentsToggle).toHaveAttribute("aria-checked", "false");

    const grantResponsePromise = page.waitForResponse((response) => {
      return (
        response.request().method() === "PATCH"
        && response.url().includes(`/api/agents/${agent.id}/permissions`)
      );
    });
    await createAgentsToggle.click();
    const grantResponse = await grantResponsePromise;
    expect(grantResponse.ok()).toBe(true);
    const grantedPayload = (await grantResponse.json()) as Agent;
    expect(Boolean(grantedPayload.permissions?.canCreateAgents)).toBe(true);
    await expect(createAgentsToggle).toHaveAttribute("aria-checked", "true");

    const revokeResponsePromise = page.waitForResponse((response) => {
      return (
        response.request().method() === "PATCH"
        && response.url().includes(`/api/agents/${agent.id}/permissions`)
      );
    });
    await createAgentsToggle.click();
    const revokeResponse = await revokeResponsePromise;
    expect(revokeResponse.ok()).toBe(true);
    const revokedPayload = (await revokeResponse.json()) as Agent;
    expect(Boolean(revokedPayload.permissions?.canCreateAgents)).toBe(false);
    await expect(createAgentsToggle).toHaveAttribute("aria-checked", "false");
  } finally {
    await adminApi.dispose();
  }
});

test("7. session logout blocks protected pages", async ({ page }) => {
  const bootstrap = requireBootstrapAdmin();
  const adminApi = await playwrightRequest.newContext();

  try {
    await signInByApi(adminApi, bootstrap.credentials);
    const company = await createCompany(adminApi, `E2E Logout ${uniqueSuffix()}`);

    await signInThroughUi(page, bootstrap.credentials, `/${company.issuePrefix}/dashboard`);
    await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/dashboard$`));

    await page.goto("/instance/settings/general");
    await expect(page.getByRole("heading", { name: "General" })).toBeVisible();
    await page.getByRole("button", { name: "Sign out" }).click();

    await expect(page).toHaveURL(/\/auth/);

    await page.goto(`/${company.issuePrefix}/dashboard`);
    await expect(page).toHaveURL(/\/auth\?next=/);

    const session = await requestJson<SessionPayload>(page.request, "/auth/get-session");
    expect(session.status).toBe(401);
  } finally {
    await adminApi.dispose();
  }
});

test("8. first user is promoted to instance admin and can write instance settings", async () => {
  const bootstrap = requireBootstrapAdmin();
  expect(bootstrap.signUp.user.isInstanceAdmin).toBe(true);

  const adminApi = await playwrightRequest.newContext();
  const secondUserApi = await playwrightRequest.newContext();

  try {
    await signInByApi(adminApi, bootstrap.credentials);

    const before = await api<Record<string, unknown>>(adminApi, "/instance/settings/general");
    const beforeKeyboardShortcuts = before.keyboardShortcuts === true || before.keyboard_shortcuts === true;
    const nextKeyboardShortcuts = !beforeKeyboardShortcuts;

    await api<Record<string, unknown>>(adminApi, "/instance/settings/general", {
      method: "PATCH",
      body: { keyboard_shortcuts: nextKeyboardShortcuts },
    });

    const after = await api<Record<string, unknown>>(adminApi, "/instance/settings/general");
    const afterKeyboardShortcuts = after.keyboardShortcuts === true || after.keyboard_shortcuts === true;
    expect(afterKeyboardShortcuts).toBe(nextKeyboardShortcuts);

    const secondUser = makeCredentials("non-admin-user");
    const secondSignUp = await signUpByApi(secondUserApi, secondUser);
    expect(secondSignUp.user.isInstanceAdmin).toBe(false);

    const forbidden = await requestJson<Record<string, unknown>>(secondUserApi, "/instance/settings/general", {
      method: "PATCH",
      body: { keyboard_shortcuts: !nextKeyboardShortcuts },
    });
    expect(forbidden.status).toBe(403);
  } finally {
    await adminApi.dispose();
    await secondUserApi.dispose();
  }
});
