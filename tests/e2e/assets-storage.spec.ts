import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const pngBuffer = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
  "base64"
);
const serverDir = fileURLToPath(new URL("../../server", import.meta.url));
const dbPath = fileURLToPath(new URL("../../server/.paperclip-test/paperclip.db", import.meta.url));
const baseURL = "http://localhost:3100";

function ensureAssetsSchema() {
  const script = `
    import { Database } from "bun:sqlite";
    const db = new Database(process.env.DB_PATH);
    const columns = new Set(db.prepare("PRAGMA table_info(assets)").all().map((row) => row.name));
    if (!columns.has("sha256")) {
      db.exec("ALTER TABLE assets ADD COLUMN sha256 TEXT");
    }
    if (!columns.has("created_by_user_id")) {
      db.exec("ALTER TABLE assets ADD COLUMN created_by_user_id TEXT");
    }
    if (!columns.has("updated_at")) {
      db.exec("ALTER TABLE assets ADD COLUMN updated_at INTEGER");
    }
    db.close();
  `;

  execFileSync("bun", ["-e", script], {
    cwd: serverDir,
    env: { ...process.env, DB_PATH: dbPath },
  });
}

test.describe.serial("Assets Storage", () => {
  let companyId: string;
  let assetId: string;
  let logoAssetId: string;

  test.beforeAll(() => {
    ensureAssetsSchema();
  });

  async function postFile(path: string, fileName: string) {
    const formData = new FormData();
    formData.append("file", new Blob([pngBuffer], { type: "image/png" }), fileName);
    return fetch(`${baseURL}${path}`, {
      method: "POST",
      body: formData,
    });
  }

  test("setup: create a company", async ({ request }) => {
    const res = await request.post("/api/companies", {
      data: { name: "Assets Storage Co" },
    });
    expect(res.status()).toBe(201);
    companyId = (await res.json()).id;
  });

  test("upload image via multipart form", async () => {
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

  test("serve asset content with correct content-type", async () => {
    const res = await fetch(`${baseURL}/api/assets/${assetId}/content`);
    expect(res.ok).toBeTruthy();
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(Number(res.headers.get("content-length"))).toBe(pngBuffer.length);
    const body = Buffer.from(await res.arrayBuffer());
    expect(Buffer.compare(body, pngBuffer)).toBe(0);
  });

  test("missing asset content returns 404", async () => {
    const res = await fetch(
      `${baseURL}/api/assets/00000000-0000-0000-0000-000000000000/content`
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  test("company logo upload stores asset and updates company branding", async ({ request }) => {
    const uploadRes = await postFile(`/api/companies/${companyId}/logo`, "logo.png");
    expect(uploadRes.status).toBe(201);
    const logo = await uploadRes.json();
    expect(logo.id).toBeTruthy();
    expect(logo.companyId).toBe(companyId);
    expect(logo.contentType).toBe("image/png");
    logoAssetId = logo.id;

    const companyRes = await request.get(`/api/companies/${companyId}`);
    expect(companyRes.ok()).toBeTruthy();
    const company = await companyRes.json();
    expect(company.logoAssetId).toBe(logoAssetId);
    expect(company.logoUrl).toBe(`/api/assets/${logoAssetId}/content`);
  });

  test("serve company logo content", async () => {
    const res = await fetch(`${baseURL}/api/assets/${logoAssetId}/content`);
    expect(res.ok).toBeTruthy();
    expect(res.headers.get("content-type")).toBe("image/png");
    const body = Buffer.from(await res.arrayBuffer());
    expect(Buffer.compare(body, pngBuffer)).toBe(0);
  });

  test("image upload without a file returns 400", async () => {
    const formData = new FormData();
    formData.append("note", "missing file");
    const res = await fetch(`${baseURL}/api/companies/${companyId}/assets/images`, {
      method: "POST",
      body: formData,
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  test("logo upload for missing company returns 404", async () => {
    const res = await postFile(
      "/api/companies/00000000-0000-0000-0000-000000000000/logo",
      "logo.png"
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });
});
