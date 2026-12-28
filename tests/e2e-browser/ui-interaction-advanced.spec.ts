import { expect, test, type Page } from "@playwright/test";
import {
  api,
  attachFailureDiagnostics,
  createAgent,
  createCompany,
  createDocument,
  createIssue,
  type Issue,
  resetCompanies,
} from "./helpers";

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function openCommandPalette(page: Page) {
  const dialog = page.getByRole("dialog");

  await page.locator("body").click();

  for (const combo of ["Meta+K", "Control+K"]) {
    await page.keyboard.press(combo);
    try {
      await expect(dialog).toBeVisible({ timeout: 1_500 });
      return dialog;
    } catch {
      // Try the next shortcut variant.
    }
  }

  // Fallback for environments where synthetic keyboard modifiers are intercepted.
  await page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
  });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function dragIssueCardToIssueCard(page: Page, sourceTitle: string, targetTitle: string) {
  const sourceCard = page.locator("a").filter({ hasText: sourceTitle }).first();
  const targetCard = page.locator("a").filter({ hasText: targetTitle }).first();

  await expect(sourceCard).toBeVisible();
  await expect(targetCard).toBeVisible();

  const sourceBox = await sourceCard.boundingBox();
  const targetBox = await targetCard.boundingBox();
  if (!sourceBox || !targetBox) {
    throw new Error("Unable to resolve kanban card coordinates for drag and drop.");
  }

  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2, { steps: 20 });
  await page.mouse.up();
}

type IssueDocumentRecord = {
  id: string;
  key: string;
  title: string | null;
  body: string;
  latestRevisionId: string | null;
};

type HeartbeatRunRecord = {
  id: string;
  status: string;
};

type LiveRunRecord = {
  id: string;
  status: string;
};

test.beforeEach(async () => { await resetCompanies(); });
test.afterEach(async ({ page }, testInfo) => { await attachFailureDiagnostics(page, testInfo); });

test("command palette opens with shortcut and returns search results", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Palette Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Palette Agent ${stamp}`);
  const issue = await createIssue(company.id, agent.id, `Palette Search Target ${stamp}`);

  await page.goto(`/${company.issuePrefix}/dashboard`);

  const palette = await openCommandPalette(page);
  const input = palette.getByPlaceholder("Search issues, agents, projects...");
  await input.fill(`Target ${stamp}`);

  const result = palette.getByText(issue.title).first();
  await expect(result).toBeVisible();
  await result.click();

  await expect(page).toHaveURL(new RegExp(`/${escapeRegExp(company.issuePrefix)}/issues/${escapeRegExp(issue.identifier)}$`));
});

test("keyboard shortcut opens keyboard shortcuts cheatsheet", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Shortcut Co ${stamp}`);

  await api<Record<string, unknown>>("/instance/settings/general", {
    method: "PATCH",
    body: { keyboardShortcuts: true, keyboard_shortcuts: true },
  });
  const generalSettings = await api<Record<string, unknown>>("/instance/settings/general");
  expect(generalSettings.keyboardShortcuts ?? generalSettings.keyboard_shortcuts).toBe(true);

  await page.goto(`/${company.issuePrefix}/dashboard`);
  await page.keyboard.press("Shift+Slash");
  let opened = false;
  try {
    await expect(page.getByRole("heading", { name: "Keyboard shortcuts" })).toBeVisible({ timeout: 1_500 });
    opened = true;
  } catch {
    opened = false;
  }
  if (!opened) {
    await page.evaluate(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true }));
    });
  }

  const title = page.getByRole("heading", { name: "Keyboard shortcuts" });
  await expect(title).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(title).not.toBeVisible();
});

test("kanban board drag and drop updates issue status", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Kanban Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Kanban Agent ${stamp}`);
  const sourceIssue = await createIssue(company.id, agent.id, `Move Card ${stamp}`, { status: "todo" });
  await createIssue(company.id, agent.id, `Target Card ${stamp}`, { status: "in_progress" });

  await page.goto(`/${company.issuePrefix}/issues`);
  await page.getByTitle("Board view").click();

  await dragIssueCardToIssueCard(page, sourceIssue.title, `Target Card ${stamp}`);

  await expect
    .poll(async () => {
      const latest = await api<Issue>(`/companies/${company.id}/issues/${sourceIssue.id}`);
      return latest.status;
    })
    .toBe("in_progress");
});

test("theme toggle switches between dark and light modes", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Theme Co ${stamp}`);

  await page.goto(`/${company.issuePrefix}/dashboard`);

  const themeToggle = page.getByRole("button", { name: /Switch to (light|dark) mode/i }).first();
  const initialDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));

  await themeToggle.click();

  await expect
    .poll(async () => page.evaluate(() => document.documentElement.classList.contains("dark")))
    .toBe(!initialDark);

  const storedTheme = await page.evaluate(() => window.localStorage.getItem("paperclip.theme"));
  expect(storedTheme).toBe(initialDark ? "light" : "dark");
});

test("mobile navigation (MOBILE_BOTTOM_NAV) shows bottom nav links and supports sidebar toggle", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Mobile Nav Co ${stamp}`);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/${company.issuePrefix}/dashboard`);

  const mobileNav = page.getByRole("navigation", { name: "Mobile navigation" });
  await expect(mobileNav).toBeVisible();
  await expect(mobileNav.getByRole("link", { name: "Home" })).toBeVisible();
  await expect(mobileNav.getByRole("link", { name: "Issues" })).toBeVisible();
  await expect(mobileNav.getByRole("link", { name: "Agents" })).toBeVisible();
  await expect(mobileNav.getByRole("link", { name: "Inbox" })).toBeVisible();

  await mobileNav.getByRole("link", { name: "Issues" }).click();
  await expect(page).toHaveURL(new RegExp(`/${escapeRegExp(company.issuePrefix)}/issues$`));
  await expect(mobileNav.getByRole("link", { name: "Issues" })).toHaveAttribute("aria-current", "page");

  const openSidebar = page.getByRole("button", { name: "Open sidebar" });
  await expect(openSidebar).toBeVisible();
  await openSidebar.click();

  const closeSidebar = page.getByRole("button", { name: "Close sidebar" });
  await expect(closeSidebar).toBeVisible();
  await closeSidebar.click({ position: { x: 380, y: 20 } });
  await expect(closeSidebar).toHaveCount(0);
});

test("issues list supports multi-facet filtering", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Filter Co ${stamp}`);
  const agentA = await createAgent(company.id, `Filter Agent A ${stamp}`);
  const agentB = await createAgent(company.id, `Filter Agent B ${stamp}`);

  const matching = await createIssue(company.id, agentA.id, `Matching Issue ${stamp}`, {
    status: "todo",
    priority: "high",
  });
  await createIssue(company.id, agentA.id, `Wrong Status ${stamp}`, {
    status: "done",
    priority: "high",
  });
  await createIssue(company.id, agentB.id, `Wrong Assignee ${stamp}`, {
    status: "todo",
    priority: "high",
  });
  await createIssue(company.id, agentA.id, `Wrong Priority ${stamp}`, {
    status: "todo",
    priority: "low",
  });

  await page.goto(`/${company.issuePrefix}/issues`);
  await page.getByRole("button", { name: /Filter/i }).first().click();
  await expect(page.getByText("Quick filters")).toBeVisible();

  await page.locator("label").filter({ hasText: "Todo" }).first().click();
  await page.locator("label").filter({ hasText: "High" }).first().click();
  await page.locator("label").filter({ hasText: agentA.name }).first().click();
  await page.keyboard.press("Escape");

  await expect(page.locator('[data-inbox-issue-link]').filter({ hasText: matching.title })).toHaveCount(1);
  await expect(page.locator('[data-inbox-issue-link]').filter({ hasText: `Wrong Status ${stamp}` })).toHaveCount(0);
  await expect(page.locator('[data-inbox-issue-link]').filter({ hasText: `Wrong Assignee ${stamp}` })).toHaveCount(0);
  await expect(page.locator('[data-inbox-issue-link]').filter({ hasText: `Wrong Priority ${stamp}` })).toHaveCount(0);
});

test("issue title supports inline editing and persists changes", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Inline Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Inline Agent ${stamp}`);
  const issue = await createIssue(company.id, agent.id, `Inline Original ${stamp}`);
  const nextTitle = `Inline Updated ${stamp}`;

  await page.goto(`/${company.issuePrefix}/issues/${issue.identifier}`);

  const title = page.getByRole("heading", { name: issue.title, level: 2 });
  await expect(title).toBeVisible();
  await title.click();

  const titleEditor = page.locator("textarea").first();
  await expect(titleEditor).toBeVisible();
  await titleEditor.fill(nextTitle);
  await titleEditor.press("Enter");

  await expect(page.getByRole("heading", { name: nextTitle, level: 2 })).toBeVisible();
  await expect
    .poll(async () => {
      const latest = await api<Issue>(`/companies/${company.id}/issues/${issue.id}`);
      return latest.title;
    })
    .toBe(nextTitle);
});

test("issue documents autosave draft edits to the latest revision", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Autosave Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Autosave Agent ${stamp}`);
  const issue = await createIssue(company.id, agent.id, `Autosave Issue ${stamp}`);
  const documentKey = `autosave-${stamp}`;
  await createDocument(
    company.id,
    issue.id,
    documentKey,
    `Autosave Doc ${stamp}`,
    `# Autosave ${stamp}\n\nInitial body.`,
  );

  await page.goto(`/${company.issuePrefix}/issues/${issue.identifier}`);

  const documentCard = page.locator(`#document-${documentKey}`);
  await expect(documentCard).toBeVisible();

  await documentCard.getByTitle("Document actions").click();
  await page.getByRole("menuitem", { name: "Edit document" }).click();

  const autosaveLine = `Autosave line ${stamp}`;
  const editor = documentCard.locator('[contenteditable="true"]').first();
  await expect(editor).toBeVisible();
  await editor.click();
  await editor.press("End");
  await editor.type(`\n${autosaveLine}`);

  await expect(documentCard.getByText("Saved", { exact: true })).toBeVisible();
  await expect
    .poll(async () => {
      const latest = await api<IssueDocumentRecord>(
        `/issues/${issue.id}/documents/${encodeURIComponent(documentKey)}`,
      );
      return latest.body.includes(autosaveLine);
    })
    .toBe(true);
});

test("document conflict UI appears when remote revision changes during local edit", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Conflict Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Conflict Agent ${stamp}`);
  const issue = await createIssue(company.id, agent.id, `Conflict Issue ${stamp}`);
  const documentKey = `conflict-${stamp}`;
  await createDocument(
    company.id,
    issue.id,
    documentKey,
    `Conflict Doc ${stamp}`,
    `# Conflict ${stamp}\n\nInitial body.`,
  );

  await page.goto(`/${company.issuePrefix}/issues/${issue.identifier}`);

  const documentCard = page.locator(`#document-${documentKey}`);
  await expect(documentCard).toBeVisible();

  await documentCard.getByTitle("Document actions").click();
  await page.getByRole("menuitem", { name: "Edit document" }).click();

  let conflictInjected = false;
  await page.route(`**/api/issues/${issue.id}/documents/${encodeURIComponent(documentKey)}`, async (route) => {
    if (!conflictInjected && route.request().method() === "PUT") {
      conflictInjected = true;
      await route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          code: "DOCUMENT_CONFLICT",
          message: "Document changed remotely",
        }),
      });
      return;
    }
    await route.continue();
  });

  await api<IssueDocumentRecord>(`/issues/${issue.id}/documents/${encodeURIComponent(documentKey)}`, {
    method: "PUT",
    body: {
      title: `Conflict Doc ${stamp}`,
      format: "markdown",
      body: `# Remote revision ${stamp}\n\nServer update.`,
    },
  });

  const editor = documentCard.locator('[contenteditable="true"]').first();
  await expect(editor).toBeVisible();
  await editor.click();
  await editor.press("End");
  await editor.type(`\nLocal draft ${stamp}`);

  const conflictHeading = documentCard.locator("p").filter({ hasText: /^Out of date$/ });
  await expect(conflictHeading).toBeVisible();
  expect(conflictInjected).toBe(true);
  await expect(documentCard.getByRole("button", { name: "Keep my draft" })).toBeVisible();
  await expect(documentCard.getByRole("button", { name: "Reload remote" })).toBeVisible();
  await expect(documentCard.getByRole("button", { name: "Overwrite remote" })).toBeVisible();

  await documentCard.getByRole("button", { name: "Reload remote" }).click();
  await expect(conflictHeading).toHaveCount(0);
  await expect(documentCard.getByText(`Remote revision ${stamp}`)).toBeVisible();
});

test("deep pages render breadcrumb links with expected targets", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Breadcrumb Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Breadcrumb Agent ${stamp}`);

  await page.goto(`/${company.issuePrefix}/agents/${agent.urlKey}/runs`);

  const breadcrumb = page.getByLabel("breadcrumb");
  await expect(breadcrumb).toBeVisible();

  const agentsLink = breadcrumb.getByRole("link", { name: "Agents" });
  await expect(agentsLink).toBeVisible();
  await expect(agentsLink).toHaveAttribute("href", new RegExp(`/${escapeRegExp(company.issuePrefix)}/agents`));

  const agentLink = breadcrumb.getByRole("link", { name: agent.name });
  await expect(agentLink).toBeVisible();
  await expect(agentLink).toHaveAttribute(
    "href",
    new RegExp(`/${escapeRegExp(company.issuePrefix)}/agents/${escapeRegExp(agent.urlKey)}/dashboard`),
  );

  await expect(breadcrumb.getByText("Runs")).toBeVisible();
});

test("toast notification appears after action and can be dismissed", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Toast Co ${stamp}`);

  await page.goto(`/${company.issuePrefix}/company/settings`);

  const feedbackLabel = page.getByText("Allow sharing voted AI outputs with Paperclip Labs");
  const feedbackRow = feedbackLabel.locator("xpath=ancestor::div[contains(@class,'justify-between')][1]");
  const feedbackToggle = feedbackRow.getByRole("switch");
  await feedbackToggle.click();

  const toast = page.locator("aside[aria-live='polite']").getByText(/Feedback sharing (enabled|disabled)/).first();
  await expect(toast).toBeVisible();

  await page.getByRole("button", { name: "Dismiss notification" }).first().click();
  await expect(toast).toHaveCount(0);
});

test("mine inbox tab supports only-assigned issue filtering", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Mine Co ${stamp}`);
  const mineAgent = await createAgent(company.id, `E2E Mine Agent ${stamp}`);
  const otherAgent = await createAgent(company.id, `E2E Other Agent ${stamp}`);

  const assignedToMine = await createIssue(company.id, mineAgent.id, `Mine Assigned Issue ${stamp}`, { status: "todo" });
  const alsoAssignedToMine = await createIssue(company.id, mineAgent.id, `Mine Assigned Issue 2 ${stamp}`, { status: "todo" });
  const assignedToOther = await createIssue(company.id, otherAgent.id, `Other Assigned Issue ${stamp}`, { status: "todo" });

  await page.goto(`/${company.issuePrefix}/inbox/mine`);
  await expect(page).toHaveURL(new RegExp(`/${escapeRegExp(company.issuePrefix)}/inbox/mine$`));
  await expect(page.getByRole("tab", { name: "Mine" })).toHaveAttribute("aria-selected", "true");

  await expect(page.locator('[data-inbox-issue-link]').filter({ hasText: assignedToMine.title })).toHaveCount(1);
  await expect(page.locator('[data-inbox-issue-link]').filter({ hasText: alsoAssignedToMine.title })).toHaveCount(1);
  await expect(page.locator('[data-inbox-issue-link]').filter({ hasText: assignedToOther.title })).toHaveCount(1);

  await page.getByRole("button", { name: /Filter/i }).first().click();
  await expect(page.getByText("Quick filters")).toBeVisible();
  await page.locator("label").filter({ hasText: mineAgent.name }).first().click();
  await page.keyboard.press("Escape");

  const visibleIssueLinks = page.locator('[data-inbox-issue-link]');
  await expect(visibleIssueLinks).toHaveCount(2);
  await expect(visibleIssueLinks.first()).toContainText(/Mine Assigned Issue/);
  await expect(page.locator('[data-inbox-issue-link]').filter({ hasText: assignedToMine.title })).toHaveCount(1);
  await expect(page.locator('[data-inbox-issue-link]').filter({ hasText: alsoAssignedToMine.title })).toHaveCount(1);
  await expect(page.locator('[data-inbox-issue-link]').filter({ hasText: assignedToOther.title })).toHaveCount(0);
});

test("unprefixed board routes redirect to company-prefixed navigation", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Prefix Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Prefix Agent ${stamp}`);
  const issue = await createIssue(company.id, agent.id, `Prefix Issue ${stamp}`);

  await page.goto("/issues");
  await expect(page).toHaveURL(new RegExp(`/${escapeRegExp(company.issuePrefix)}/issues$`));
  await expect(page.locator('[data-inbox-issue-link]').filter({ hasText: issue.title })).toHaveCount(1);

  await page.locator('[data-inbox-issue-link]').filter({ hasText: issue.title }).first().click();
  await expect(page).toHaveURL(
    new RegExp(`/${escapeRegExp(company.issuePrefix)}/issues/${escapeRegExp(issue.identifier)}$`),
  );
  await expect(page.getByLabel("breadcrumb").getByRole("link", { name: "Issues" })).toHaveAttribute(
    "href",
    new RegExp(`/${escapeRegExp(company.issuePrefix)}/issues$`),
  );
});

test("design guide page renders key reference components", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Design Guide Co ${stamp}`);

  await page.goto(`/${company.issuePrefix}/design-guide`);

  await expect(page.getByRole("heading", { name: "Design Guide" })).toBeVisible();
  await expect(page.getByText("Component Coverage")).toBeVisible();
  await expect(page.getByRole("heading", { name: "UI primitives" })).toBeVisible();
  await expect(page.getByRole("option", { name: "Open command palette" })).toBeVisible();
  await expect(page.getByText("Active Agents")).toBeVisible();
});

test("dashboard active agents panel renders live agent runs", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Active Agents Co ${stamp}`);
  const agent = await createAgent(company.id, `Active Agent ${stamp}`, {
    adapterType: "test_mock",
    adapterConfig: { delayMs: 45_000, output: `Live agent ${stamp}` },
    runtimeConfig: { delayMs: 45_000, output: `Live agent ${stamp}` },
  });
  const issue = await createIssue(company.id, agent.id, `Active Run Issue ${stamp}`, { status: "todo" });

  const run = await api<HeartbeatRunRecord>(`/agents/${agent.id}/heartbeat/invoke?companyId=${company.id}`, {
    method: "POST",
    body: { issueId: issue.id },
  });
  expect(run.id).toBeTruthy();
  // The worker can start between enqueue and the response reaching the browser.
  expect(run.status).toMatch(/^(queued|running)$/);

  await expect
    .poll(async () => {
      const liveRuns = await api<LiveRunRecord[]>(`/companies/${company.id}/live-runs`);
      return liveRuns.find((candidate) => candidate.id === run.id)?.status ?? null;
    })
    .toMatch(/^(queued|running)$/);
  await expect
    .poll(async () => {
      const liveRuns = await api<LiveRunRecord[]>(`/companies/${company.id}/live-runs`);
      return liveRuns.some((candidate) => candidate.id === run.id);
    })
    .toBe(true);

  await page.goto(`/${company.issuePrefix}/dashboard`);
  await expect.poll(async () => (await page.locator("#root").innerText()).trim().length).toBeGreaterThan(0);

  const runLink = page.locator(`a[href*="/agents/${agent.id}/runs/${run.id}"]`).first();
  await expect(runLink).toBeVisible({ timeout: 20_000 });

  // Scope active-state assertions to the exact run card to avoid page-level text false positives.
  const runCard = runLink.locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
  await expect(runCard).toContainText(issue.identifier);
  await expect(runCard.getByText(/^Live now$/)).toBeVisible();
});
