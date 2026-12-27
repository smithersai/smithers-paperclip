import { describe, expect, it } from "vitest";
import { companyPortabilityImportSchema, companyPortabilityPreviewSchema } from "./index.js";

describe("inline company portability", () => {
  const target = { mode: "new_company" };

  it("preserves mixed file contents and optional media types through preview and import", () => {
    const files = {
      "notes.md": "Résumé\n",
      "empty.txt": "",
      "blob.bin": { encoding: "base64", data: "AP8=" },
      "unknown.bin": { encoding: "base64", data: "AQ==", contentType: null },
      "file.txt": { encoding: "base64", data: "YQ==", contentType: "text/plain" },
    };
    const request = { source: { type: "inline", files }, target };
    const preview = companyPortabilityPreviewSchema.parse(request);
    expect(preview).toStrictEqual(request);
    expect(companyPortabilityImportSchema.parse(JSON.parse(JSON.stringify(preview)))).toStrictEqual(request);
  });

  it.each([
    { encoding: "hex", data: "ff" },
    { encoding: "base64", data: 1 },
    { encoding: "base64", data: "YQ==", contentType: "" },
  ])("rejects an invalid entry alongside valid text (%j)", (entry) => {
    const files = { "notes.md": "OK", "file.bin": entry };
    const request = { source: { type: "inline", files }, target };
    expect(companyPortabilityPreviewSchema.safeParse(request).success).toBe(false);
    expect(companyPortabilityImportSchema.safeParse(request).success).toBe(false);
  });
});
