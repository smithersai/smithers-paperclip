import { expect, test } from "@playwright/test";
import {
  resetCompanies,
  createCompany,
  createAgent,
  createIssue,
  createDocument,
  attachFailureDiagnostics,
  api,
  type Document,
} from "./helpers";

test.beforeEach(async () => { await resetCompanies(); });
test.afterEach(async ({ page }, testInfo) => { await attachFailureDiagnostics(page, testInfo); });

test("creates a document on an issue via API and lists it", async () => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Doc Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Doc Agent ${stamp}`);
  const issue = await createIssue(company.id, agent.id, `E2E Doc Issue ${stamp}`);

  const doc = await createDocument(
    company.id,
    issue.id,
    `spec-${stamp}`,
    `Spec Document ${stamp}`,
    "# Specification\n\nThis is the spec content.",
  );

  expect(doc.key).toBe(`spec-${stamp}`);

  const docs = await api<Document[]>(`/companies/${company.id}/issues/${issue.id}/documents`);
  expect(docs.some((d) => d.key === `spec-${stamp}`)).toBe(true);
});

test("multiple comments on an issue display correctly", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E MultiComment Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E MultiComment Agent ${stamp}`);
  const issue = await createIssue(company.id, agent.id, `E2E MultiComment Issue ${stamp}`);

  // Create comments via API
  const comments = ["First comment", "Second comment", "Third comment"];
  for (const body of comments) {
    await api(`/companies/${company.id}/issues/${issue.id}/comments`, {
      method: "POST",
      body: { body: `${body} ${stamp}` },
    });
  }

  await page.goto(`/${company.issuePrefix}/issues/${issue.identifier}`);
  await expect(page.getByText(issue.title).first()).toBeVisible();

  // All three comments should be visible
  for (const body of comments) {
    await expect(page.getByText(`${body} ${stamp}`).first()).toBeVisible();
  }
});
