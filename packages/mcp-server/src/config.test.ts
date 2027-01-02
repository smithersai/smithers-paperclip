import { describe, expect, it } from "vitest";
import { PaperclipApiClient } from "./client.js";
import { normalizeApiUrl, readConfigFromEnv } from "./config.js";

const env = {
  PAPERCLIP_API_URL: "https://paperclip.example",
  PAPERCLIP_API_KEY: "test-key",
};

describe("Paperclip configuration", () => {
  it.each(["PAPERCLIP_API_URL", "PAPERCLIP_API_KEY"])("requires a nonblank %s", (key) => {
    for (const value of [undefined, "", " \t\n"]) {
      expect(() => readConfigFromEnv({ ...env, [key]: value })).toThrow(`Missing ${key}`);
    }
  });

  it.each([
    ["", "/api"],
    ["/api", "/api"],
    ["/team/api", "/team/api"],
    ["/team/myapi", "/team/myapi/api"],
    ["/api/v2", "/api/v2/api"],
  ])("normalizes the base path '%s' idempotently", (base, expected) => {
    for (const suffix of ["", "/", "///"]) {
      const normalized = normalizeApiUrl(` \t${env.PAPERCLIP_API_URL}${base}${suffix}\n`);
      expect(normalized).toBe(env.PAPERCLIP_API_URL + expected);
      expect(normalizeApiUrl(normalized)).toBe(normalized);
    }
  });

  it.each([
    { field: "companyId", key: "PAPERCLIP_COMPANY_ID", resolve: "resolveCompanyId" },
    { field: "agentId", key: "PAPERCLIP_AGENT_ID", resolve: "resolveAgentId" },
  ] as const)("resolves $field independently of other configured IDs", ({ field, key, resolve }) => {
    for (const [configured, fallback] of [
      [undefined, null],
      ["", null],
      [" \t", null],
      [" default-id ", "default-id"],
    ] as const) {
      const config = readConfigFromEnv({
        ...env,
        PAPERCLIP_COMPANY_ID: "other-company",
        PAPERCLIP_AGENT_ID: "other-agent",
        PAPERCLIP_RUN_ID: "other-run",
        [key]: configured,
      });
      const client = new PaperclipApiClient(config);
      expect(client.defaults[field]).toBe(fallback);
      expect(client[resolve](" explicit-id ")).toBe("explicit-id");
      for (const input of [undefined, null, "", " \n"]) {
        if (fallback === null) {
          expect(() => client[resolve](input)).toThrow(`${field} is required because ${key} is not set`);
        } else {
          expect(client[resolve](input)).toBe(fallback);
        }
      }
    }
  });
});
