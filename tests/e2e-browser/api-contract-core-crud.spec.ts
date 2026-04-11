import { expect, test } from "@playwright/test";
import { API_BASE, createAgent, createCompany, createIssue, resetCompanies } from "./helpers";

test.beforeEach(async () => {
  await resetCompanies();
});

test("health and status compatibility endpoints include database probe state", async () => {
  const healthResponse = await fetch(`${API_BASE}/health`);
  expect(healthResponse.status).toBe(200);
  const health = await healthResponse.json();
  expect(health.status).toBe("ok");
  expect(health.database?.status).toBe("ok");

  const statusResponse = await fetch(`${API_BASE}/status`);
  expect(statusResponse.status).toBe(200);
  const status = await statusResponse.json();
  expect(status.status).toBe("ok");
  expect(status.database?.status).toBe("ok");
});

test("company branding only accepts branding fields", async () => {
  const company = await createCompany(`Branding Co ${Date.now()}`);

  const invalidResponse = await fetch(`${API_BASE}/companies/${company.id}/branding`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Nope" }),
  });
  expect(invalidResponse.status).toBe(400);
  const invalidBody = await invalidResponse.json();
  expect(invalidBody.error?.code).toBe("VALIDATION");

  const validResponse = await fetch(`${API_BASE}/companies/${company.id}/branding`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ brandColor: "#112233" }),
  });
  expect(validResponse.status).toBe(200);
  const validBody = await validResponse.json();
  expect(validBody.brandColor).toBe("#112233");
});

test("invalid issue status transitions return unprocessable errors", async () => {
  const company = await createCompany(`Transitions Co ${Date.now()}`);
  const agent = await createAgent(company.id, `Transitions Agent ${Date.now()}`);
  const issue = await createIssue(company.id, agent.id, `Transitions Issue ${Date.now()}`);

  const response = await fetch(`${API_BASE}/companies/${company.id}/issues/${issue.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status: "done" }),
  });

  expect(response.status).toBe(422);
  const body = await response.json();
  expect(body.error?.code).toBe("UNPROCESSABLE");
});

test("missing company ids return clear scoping errors", async () => {
  const response = await fetch(`${API_BASE}/companies/not-a-company/issues`);
  expect(response.status).toBe(404);
  const body = await response.json();
  expect(body.error?.code).toBe("NOT_FOUND");
  expect(String(body.error?.message ?? "")).toContain("Company");
});

test("attachment assets are served with safe download headers", async () => {
  const company = await createCompany(`Attachment Co ${Date.now()}`);
  const agent = await createAgent(company.id, `Attachment Agent ${Date.now()}`);
  const issue = await createIssue(company.id, agent.id, `Attachment Issue ${Date.now()}`);

  const htmlForm = new FormData();
  htmlForm.append(
    "file",
    new File([Buffer.from("<!doctype html><html><body>unsafe</body></html>")], "unsafe.html", {
      type: "text/html",
    }),
  );
  const htmlUpload = await fetch(`${API_BASE}/companies/${company.id}/issues/${issue.id}/attachments`, {
    method: "POST",
    body: htmlForm,
  });
  expect(htmlUpload.status).toBe(201);
  const htmlAttachment = await htmlUpload.json();
  expect(typeof htmlAttachment.assetId).toBe("string");

  const htmlContent = await fetch(`${API_BASE}/assets/${htmlAttachment.assetId}/content`);
  expect(htmlContent.status).toBe(200);
  expect(htmlContent.headers.get("x-content-type-options")).toBe("nosniff");
  expect(htmlContent.headers.get("content-disposition") ?? "").toContain("attachment;");

  const pngForm = new FormData();
  const pngBytes = Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47,
    0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52,
  ]);
  pngForm.append("file", new File([pngBytes], "tiny.png", { type: "image/png" }));
  const pngUpload = await fetch(`${API_BASE}/companies/${company.id}/issues/${issue.id}/attachments`, {
    method: "POST",
    body: pngForm,
  });
  expect(pngUpload.status).toBe(201);
  const pngAttachment = await pngUpload.json();

  const pngContent = await fetch(`${API_BASE}/assets/${pngAttachment.assetId}/content`);
  expect(pngContent.status).toBe(200);
  expect(pngContent.headers.get("content-disposition") ?? "").toContain("inline;");

  const zipForm = new FormData();
  zipForm.append(
    "file",
    new File([Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])], "archive.zip", {
      type: "application/zip",
    }),
  );
  const zipUpload = await fetch(`${API_BASE}/companies/${company.id}/issues/${issue.id}/attachments`, {
    method: "POST",
    body: zipForm,
  });
  expect(zipUpload.status).toBe(201);
});
