import { Hono } from "hono";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TelemetryEventEnvelope } from "../../../packages/shared/src/telemetry/types.js";
import type { ServerConfig } from "../src/config.js";
import { closeDatabase, initDatabase } from "../src/domain/db/client.js";
import { migrateDatabase } from "../src/domain/db/migrate.js";
import { resolveInstancePath } from "../src/instance.js";
import { initSecrets, resetSecretsForTest } from "../src/secrets/index.js";
import { initStorage, resetStorageForTest } from "../src/storage/index.js";
import { createConfiguredStorageProvider } from "../src/storage/provider.js";
import { createServerTelemetry } from "../src/telemetry.js";
import { companyRoutes } from "../src/api/compatibility-routes/companies.js";
import { projectRoutes } from "../src/api/compatibility-routes/projects.js";
import { routineRoutes } from "../src/api/compatibility-routes/routines.js";
import { settingsRoutes } from "../src/api/compatibility-routes/settings.js";
import { authMiddleware } from "../src/api/middleware/auth.js";
import type { AppEnv } from "../src/api/types.js";

const ORIGINAL_ENV = { ...process.env };
const CI_ENV_VARS = ["CI", "CONTINUOUS_INTEGRATION", "BUILD_NUMBER", "GITHUB_ACTIONS", "GITLAB_CI"];

interface TestRequest {
  get(url: string, opts?: { headers?: Record<string, string> }): Promise<Response>;
  post(url: string, opts?: { data?: unknown; headers?: Record<string, string> }): Promise<Response>;
  patch(url: string, opts?: { data?: unknown; headers?: Record<string, string> }): Promise<Response>;
  put(url: string, opts?: { data?: unknown; headers?: Record<string, string> }): Promise<Response>;
  delete(url: string, opts?: { headers?: Record<string, string> }): Promise<Response>;
}

interface TestContext {
  app: Hono<AppEnv>;
  request: TestRequest;
  config: ServerConfig;
  cleanup: () => void;
}

describe("Telemetry", () => {
  let ctx: TestContext;
  let tempDirs: string[];
  let sentEnvelopes: TelemetryEventEnvelope[];
  let actionCounter: number;

  beforeEach(async () => {
    tempDirs = [];
    sentEnvelopes = [];
    actionCounter = 0;

    process.env = { ...ORIGINAL_ENV };
    for (const key of CI_ENV_VARS) {
      delete process.env[key];
    }
    delete process.env.DO_NOT_TRACK;
    delete process.env.PAPERCLIP_TELEMETRY_DISABLED;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        if (typeof init?.body === "string") {
          sentEnvelopes.push(JSON.parse(init.body) as TelemetryEventEnvelope);
        }
        return { ok: true } as Response;
      }),
    );

    ctx = await setupTelemetryTestApp({ instanceDir: createTempDir(tempDirs) });
  });

  afterEach(() => {
    ctx.cleanup();
    process.env = { ...ORIGINAL_ENV };
    vi.unstubAllGlobals();

    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("telemetry is disabled by default when telemetry setting is unset", async () => {
    const generalSettings = await getGeneralSettings(ctx);
    expect(generalSettings.telemetry_enabled).toBeUndefined();
    expect(ctx.config.telemetry).toBe(false);

    const statePath = getTelemetryStatePath(ctx);
    await createProjectAndRoutineActions(ctx, `default-off-${nextActionToken()}`);

    expect(sentEnvelopes).toHaveLength(0);
    expect(existsSync(statePath)).toBe(false);
  });

  it("supports enabling and disabling telemetry via instance settings", async () => {
    await setTelemetryEnabled(ctx, true);
    await createProjectAndRoutineActions(ctx, `enabled-${nextActionToken()}`);

    expect(recordedEventNames(sentEnvelopes)).toEqual(["project.created", "routine.created"]);

    await setTelemetryEnabled(ctx, false);
    await createProjectAndRoutineActions(ctx, `disabled-${nextActionToken()}`);

    expect(recordedEventNames(sentEnvelopes)).toEqual(["project.created", "routine.created"]);
  });

  it("supports optional configuration opt-out via PAPERCLIP_TELEMETRY_DISABLED and CI env vars", async () => {
    await setTelemetryEnabled(ctx, true);
    const statePath = getTelemetryStatePath(ctx);

    process.env.PAPERCLIP_TELEMETRY_DISABLED = "1";
    await createProjectAndRoutineActions(ctx, `env-disabled-${nextActionToken()}`);
    expect(sentEnvelopes).toHaveLength(0);
    expect(existsSync(statePath)).toBe(false);

    delete process.env.PAPERCLIP_TELEMETRY_DISABLED;

    for (let index = 0; index < CI_ENV_VARS.length; index += 1) {
      const key = CI_ENV_VARS[index]!;
      process.env[key] = index % 2 === 0 ? "1" : "true";

      await createProjectAndRoutineActions(ctx, `ci-${key.toLowerCase()}-${nextActionToken()}`);
      expect(sentEnvelopes).toHaveLength(0);
      expect(existsSync(statePath)).toBe(false);

      delete process.env[key];
    }
  });

  it("applies consent state so tracking starts and stops when DO_NOT_TRACK changes", async () => {
    await setTelemetryEnabled(ctx, true);
    const statePath = getTelemetryStatePath(ctx);

    process.env.DO_NOT_TRACK = "1";
    await createProjectAndRoutineActions(ctx, `consent-denied-${nextActionToken()}`);
    expect(sentEnvelopes).toHaveLength(0);
    expect(existsSync(statePath)).toBe(false);

    delete process.env.DO_NOT_TRACK;
    await createProjectAndRoutineActions(ctx, `consent-granted-${nextActionToken()}`);
    expect(recordedEventNames(sentEnvelopes)).toEqual(["project.created", "routine.created"]);

    process.env.DO_NOT_TRACK = "1";
    await createProjectAndRoutineActions(ctx, `consent-revoked-${nextActionToken()}`);
    expect(recordedEventNames(sentEnvelopes)).toEqual(["project.created", "routine.created"]);
  });

  it("initializes state lazily, reuses persisted install id, and recovers from corrupted state", async () => {
    await setTelemetryEnabled(ctx, true);
    const statePath = getTelemetryStatePath(ctx);

    expect(existsSync(statePath)).toBe(false);

    await createProjectAndRoutineActions(ctx, `init-${nextActionToken()}`);

    expect(existsSync(statePath)).toBe(true);
    expect(sentEnvelopes).toHaveLength(2);
    expect(sentEnvelopes[0]?.installId).toBeTruthy();
    expect(sentEnvelopes[1]?.installId).toBe(sentEnvelopes[0]?.installId);

    const persistedState = JSON.parse(readFileSync(statePath, "utf-8")) as {
      installId: string;
      salt: string;
    };
    expect(persistedState.installId).toBe(sentEnvelopes[0]?.installId);
    expect(persistedState.salt.length).toBeGreaterThan(0);

    writeFileSync(statePath, "{ invalid-json", "utf-8");

    await createProjectAndRoutineActions(ctx, `recover-${nextActionToken()}`);

    expect(sentEnvelopes).toHaveLength(4);
    expect(sentEnvelopes[2]?.installId).toBeTruthy();
    expect(sentEnvelopes[2]?.installId).not.toBe(sentEnvelopes[0]?.installId);
    expect(sentEnvelopes[3]?.installId).toBe(sentEnvelopes[2]?.installId);

    const recoveredState = JSON.parse(readFileSync(statePath, "utf-8")) as {
      installId: string;
      firstSeenVersion: string;
    };
    expect(recoveredState.installId).toBe(sentEnvelopes[2]?.installId);
    expect(recoveredState.firstSeenVersion.length).toBeGreaterThan(0);
  });

  it("records telemetry envelopes for project and routine creation when enabled", async () => {
    await setTelemetryEnabled(ctx, true);
    await createProjectAndRoutineActions(ctx, `recording-${nextActionToken()}`);

    expect(sentEnvelopes).toHaveLength(2);
    expect(recordedEventNames(sentEnvelopes)).toEqual(["project.created", "routine.created"]);

    expect(sentEnvelopes[0]?.app).toBe("paperclip-server");
    expect(sentEnvelopes[0]?.schemaVersion).toBe("1");
    expect(sentEnvelopes[0]?.events[0]?.dimensions).toEqual({});
    expect(sentEnvelopes[1]?.events[0]?.dimensions).toEqual({});
    expect(sentEnvelopes[1]?.installId).toBe(sentEnvelopes[0]?.installId);
  });

  function nextActionToken(): string {
    actionCounter += 1;
    return String(actionCounter);
  }
});

async function setupTelemetryTestApp(
  configOverrides: Partial<ServerConfig> = {},
): Promise<TestContext> {
  closeDatabase();
  const generatedInstanceDir = configOverrides.instanceDir ?? mkdtempSync(join(tmpdir(), "paperclip-telemetry-e2e-instance-"));
  process.env.INSTANCE_DIR = generatedInstanceDir;
  process.env.SMITHERS_DB_PATH = join(generatedInstanceDir, "smithers.db");

  const db = initDatabase({ path: ":memory:" });
  await migrateDatabase(db);

  const config: ServerConfig = {
    deploymentMode: "local_trusted",
    exposure: "private",
    databaseMode: "sqlite-compat",
    port: 3100,
    host: "127.0.0.1",
    instanceDir: generatedInstanceDir,
    storageProvider: "local",
    secretProvider: "local",
    telemetry: false,
    ...configOverrides,
  };

  const instancePath = resolveInstancePath(config);
  initSecrets(instancePath, {
    provider: config.secretProvider,
    externalKeyMaterial: process.env.EXTERNAL_SECRET_KEY,
  });
  const storage = createConfiguredStorageProvider(config, instancePath);
  initStorage(storage.provider, storage.health);

  const app = new Hono<AppEnv>();
  const telemetry = createServerTelemetry(config);

  app.use("/api/*", authMiddleware(config));
  app.route("/api/instance", settingsRoutes());
  app.route("/api/companies", companyRoutes());
  app.route("/api/companies/:companyId/projects", projectRoutes(telemetry));
  app.route("/api/companies/:companyId/routines", routineRoutes(telemetry));

  const request: TestRequest = {
    get: (url, opts) => app.request(url, { headers: opts?.headers ?? {} }),
    post: (url, opts) =>
      app.request(url, {
        method: "POST",
        body: opts?.data ? JSON.stringify(opts.data) : undefined,
        headers: {
          ...(opts?.data ? { "Content-Type": "application/json" } : {}),
          ...(opts?.headers ?? {}),
        },
      }),
    patch: (url, opts) =>
      app.request(url, {
        method: "PATCH",
        body: opts?.data ? JSON.stringify(opts.data) : undefined,
        headers: {
          ...(opts?.data ? { "Content-Type": "application/json" } : {}),
          ...(opts?.headers ?? {}),
        },
      }),
    put: (url, opts) =>
      app.request(url, {
        method: "PUT",
        body: opts?.data ? JSON.stringify(opts.data) : undefined,
        headers: {
          ...(opts?.data ? { "Content-Type": "application/json" } : {}),
          ...(opts?.headers ?? {}),
        },
      }),
    delete: (url, opts) => app.request(url, { method: "DELETE", headers: opts?.headers ?? {} }),
  };

  return {
    app,
    request,
    config,
    cleanup: () => {
      closeDatabase();
      resetStorageForTest();
      resetSecretsForTest();
    },
  };
}

function createTempDir(tempDirs: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "paperclip-telemetry-e2e-"));
  tempDirs.push(dir);
  return dir;
}

function getTelemetryStatePath(ctx: TestContext): string {
  return join(ctx.config.instanceDir, "telemetry", "state.json");
}

function recordedEventNames(envelopes: TelemetryEventEnvelope[]): string[] {
  return envelopes.flatMap((envelope) => envelope.events.map((event) => event.name));
}

async function getGeneralSettings(ctx: TestContext): Promise<Record<string, unknown>> {
  const response = await ctx.request.get("/api/instance/settings/general");
  expect(response.ok).toBeTruthy();
  return await response.json() as Record<string, unknown>;
}

async function setTelemetryEnabled(ctx: TestContext, enabled: boolean): Promise<void> {
  const response = await ctx.request.patch("/api/instance/settings/general", {
    data: { telemetry_enabled: enabled },
  });

  expect(response.status).toBe(200);
  const body = await response.json() as Record<string, unknown>;
  expect(body.telemetry_enabled).toBe(enabled);
}

async function createProjectAndRoutineActions(ctx: TestContext, suffix: string): Promise<void> {
  const companyId = await createCompany(ctx, `Telemetry Co ${suffix}`);
  const projectId = await createProject(ctx, companyId, `Telemetry Project ${suffix}`);
  await createRoutine(ctx, companyId, projectId, `Telemetry Routine ${suffix}`);
}

async function createCompany(ctx: TestContext, name: string): Promise<string> {
  const response = await ctx.request.post("/api/companies", {
    data: { name },
  });

  expect(response.status).toBe(201);
  const body = await response.json() as { id?: string };
  expect(body.id).toBeTruthy();
  return body.id!;
}

async function createProject(ctx: TestContext, companyId: string, name: string): Promise<string> {
  const response = await ctx.request.post(`/api/companies/${companyId}/projects`, {
    data: { name },
  });

  expect(response.status).toBe(201);
  const body = await response.json() as { id?: string };
  expect(body.id).toBeTruthy();
  return body.id!;
}

async function createRoutine(
  ctx: TestContext,
  companyId: string,
  projectId: string,
  title: string,
): Promise<string> {
  const response = await ctx.request.post(`/api/companies/${companyId}/routines`, {
    data: { title, projectId },
  });

  expect(response.status).toBe(201);
  const body = await response.json() as { id?: string };
  expect(body.id).toBeTruthy();
  return body.id!;
}
