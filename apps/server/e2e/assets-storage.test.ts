import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

const pngBuffer = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
  "base64"
);

describe("Assets Storage", () => {
  let ctx: TestContext;

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let assetId: string;
  let logoAssetId: string;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  async function postFile(path: string, fileName: string) {
    const formData = new FormData();
    formData.append("file", new Blob([pngBuffer], { type: "image/png" }), fileName);
    return ctx.app.request(path, {
      method: "POST",
      body: formData,
    });
  }

  it("setup: create a company", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "Assets Storage Co" },
    });
    expect(res.status).toBe(201);
    companyId = (await res.json()).id;
  });

  it("upload image via multipart form", async () => {
    const res = await postFile(`/api/companies/${companyId}/assets/images`, "pixel.png");
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.id).toBeTruthy();
    expect(body.companyId).toBe(companyId);
    expect(body.contentType).toBe("image/png");
    expect(body.byteSize).toBe(pngBuffer.length);
    expect(body.originalFilename).toBe("pixel.png");
    assetId = body.id;
  });

  it("serve asset content with correct content-type", async () => {
    const res = await ctx.app.request(`/api/assets/${assetId}/content`);
    expect(res.ok).toBeTruthy();
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(Number(res.headers.get("content-length"))).toBe(pngBuffer.length);
    const body = Buffer.from(await res.arrayBuffer());
    expect(Buffer.compare(body, pngBuffer)).toBe(0);
  });

  it("missing asset content returns 404", async () => {
    const res = await ctx.app.request(
      `/api/assets/00000000-0000-0000-0000-000000000000/content`
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("company logo upload stores asset and updates company branding", async () => {
    const uploadRes = await postFile(`/api/companies/${companyId}/logo`, "logo.png");
    expect(uploadRes.status).toBe(201);
    const logo = await uploadRes.json();
    expect(logo.id).toBeTruthy();
    expect(logo.companyId).toBe(companyId);
    expect(logo.contentType).toBe("image/png");
    logoAssetId = logo.id;

    const companyRes = await ctx.request.get(`/api/companies/${companyId}`);
    expect(companyRes.ok).toBeTruthy();
    const company = await companyRes.json();
    expect(company.logoAssetId).toBe(logoAssetId);
    expect(company.logoUrl).toBe(`/api/assets/${logoAssetId}/content`);
  });

  it("serve company logo content", async () => {
    const res = await ctx.app.request(`/api/assets/${logoAssetId}/content`);
    expect(res.ok).toBeTruthy();
    expect(res.headers.get("content-type")).toBe("image/png");
    const body = Buffer.from(await res.arrayBuffer());
    expect(Buffer.compare(body, pngBuffer)).toBe(0);
  });

  it("image upload without a file returns 400", async () => {
    const formData = new FormData();
    formData.append("note", "missing file");
    const res = await ctx.app.request(`/api/companies/${companyId}/assets/images`, {
      method: "POST",
      body: formData,
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("logo upload for missing company returns 404", async () => {
    const res = await postFile(
      "/api/companies/00000000-0000-0000-0000-000000000000/logo",
      "logo.png"
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });
});
