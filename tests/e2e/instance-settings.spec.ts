import { test, expect } from "@playwright/test";

test.describe.serial("Instance Settings", () => {
  let companyId: string;

  test("setup: create a company", async ({ request }) => {
    const res = await request.post("/api/companies", {
      data: { name: "Instance Settings Co" },
    });
    expect(res.status()).toBe(201);
    companyId = (await res.json()).id;
  });

  test("GET general settings returns an object", async ({ request }) => {
    const res = await request.get("/api/instance/settings/general");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body).toBeTruthy();
    expect(typeof body).toBe("object");
    expect(Array.isArray(body)).toBe(false);
  });

  test("PATCH general settings updates values", async ({ request }) => {
    const res = await request.patch("/api/instance/settings/general", {
      data: {
        instance_name: "E2E Instance",
        timezone: "America/New_York",
        telemetry_enabled: true,
      },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.instance_name).toBe("E2E Instance");
    expect(body.timezone).toBe("America/New_York");
    expect(body.telemetry_enabled).toBe(true);
  });

  test("general settings persist across requests", async ({ request }) => {
    const res = await request.get("/api/instance/settings/general");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.instance_name).toBe("E2E Instance");
    expect(body.timezone).toBe("America/New_York");
    expect(body.telemetry_enabled).toBe(true);
  });

  test("GET experimental settings returns an object", async ({ request }) => {
    const res = await request.get("/api/instance/settings/experimental");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body).toBeTruthy();
    expect(typeof body).toBe("object");
    expect(Array.isArray(body)).toBe(false);
  });

  test("PATCH experimental settings updates values", async ({ request }) => {
    const res = await request.patch("/api/instance/settings/experimental", {
      data: {
        experimental_agent_autonomy: true,
        experimental_multi_agent: true,
        experimental_worktrees: false,
      },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.experimental_agent_autonomy).toBe(true);
    expect(body.experimental_multi_agent).toBe(true);
    expect(body.experimental_worktrees).toBe(false);
  });

  test("experimental settings persist across requests", async ({ request }) => {
    const res = await request.get("/api/instance/settings/experimental");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.experimental_agent_autonomy).toBe(true);
    expect(body.experimental_multi_agent).toBe(true);
    expect(body.experimental_worktrees).toBe(false);
  });

  test("GET all settings includes persisted general and experimental values", async ({ request }) => {
    const res = await request.get("/api/instance/settings");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.instance_name).toBe("E2E Instance");
    expect(body.timezone).toBe("America/New_York");
    expect(body.experimental_agent_autonomy).toBe(true);
    expect(body.experimental_multi_agent).toBe(true);
  });

  test("PATCH general settings with non-object body returns 400", async ({ request }) => {
    const res = await request.patch("/api/instance/settings/general", {
      data: 123,
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  test("PATCH experimental settings with null body returns 400", async ({ request }) => {
    const res = await request.patch("/api/instance/settings/experimental", {
      data: null,
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });
});
