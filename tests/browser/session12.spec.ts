// Session 12: homes from the Reykjavík register that have not sold since
// 2006 (D44) — found by the address lookup, valued on /verdmat with the
// register's fasteignamat, and shown on /eign without a sales history.
// Needs a server with DATABASE_URL whose database has run lukr_units_import
// and valuations_refresh; skipped otherwise. Read-only: creates no users.
import { expect, test } from "@playwright/test";
import pg from "pg";

const url = process.env.DATABASE_URL;
test.skip(!url, "DATABASE_URL not set");
let db: pg.Pool;
let home: {
  propertyId: string;
  address: string;
  postcode: string;
  type: string;
  area: number;
  rooms: number;
  built: number;
  fasteignamat: number;
} | null = null;

test.beforeAll(async ({ request }) => {
  db = new pg.Pool({ connectionString: url, max: 2 });
  // A register home with a stored estimate, a year and a fasteignamat.
  const r = await db
    .query<{ fastnum: string; fasteignamat: string }>(
      `SELECT u.fastnum, r.fasteignamat_isk AS fasteignamat
       FROM core.property_units u JOIN core.register_units r USING (fastnum)
       WHERE u.attributes_source = 'register' AND u.built_year < 2020 AND r.fasteignamat_isk > 0
         AND EXISTS (SELECT 1 FROM analytics.property_valuations v WHERE v.fastnum = u.fastnum AND v.available)
       ORDER BY u.fastnum LIMIT 20`,
    )
    .catch(() => ({ rows: [] }));
  for (const x of r.rows) {
    const res = await request.get(`/api/properties?id=${x.fastnum}`);
    if (!res.ok()) continue;
    const p = (await res.json()).property;
    if (p?.source === "register" && p.rooms && p.built && p.area) {
      home = { ...p, fasteignamat: Number(x.fasteignamat) };
      break;
    }
  }
});
test.afterAll(async () => {
  await db?.end();
});

test("the address lookup and the estimate know a home that never sold", async ({
  request,
}) => {
  test.skip(!home, "no register home in the property index");
  const h = home!;
  const found = await (
    await request.get(
      `/api/properties?q=${encodeURIComponent(`${h.address} ${h.postcode}`)}`,
    )
  ).json();
  const hit = found.properties.find(
    (p: { propertyId: string }) => p.propertyId === h.propertyId,
  );
  expect(hit?.source).toBe("register");
  const q = new URLSearchParams({
    propertyId: h.propertyId,
    postcode: h.postcode,
    type: h.type,
    area: String(h.area),
    rooms: String(h.rooms),
    built: String(h.built),
  });
  const e = await (await request.get(`/api/estimate?${q}`)).json();
  expect(e.available).toBe(true);
  // The register's fasteignamat, not one the user typed (D42, D44).
  expect(e.assessmentUsed?.source).toBe("register");
  expect(e.assessmentUsed?.value).toBe(h.fasteignamat);
});

test("/verdmat fills in the register's facts and says where they are from", async ({
  page,
}) => {
  test.skip(!home, "no register home in the property index");
  await page.goto(`/verdmat?property=${home!.propertyId}`);
  await expect(
    page.getByText("Upplýsingar úr fasteignaskrá Reykjavíkurborgar", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(page.locator('input[name="area"]')).toHaveValue(
    String(home!.area),
  );
  await expect(
    page.getByRole("link", { name: "Skoða eignina →" }),
  ).toBeVisible();
});

test("/eign shows a home without sales: no contracts, the register's values and an estimate", async ({
  page,
}) => {
  test.skip(!home, "no register home in the property index");
  await page.goto(`/eign/${home!.propertyId}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    home!.address,
  );
  await expect(page.getByTestId("overview-last-sale")).toContainText("Engin");
  await expect(page.getByTestId("overview-estimate")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Engin skráð sala" }),
  ).toBeVisible();
  await expect(page.locator(".history-list")).toHaveCount(0);
  // Icelandic digit grouping (lib/format.ts).
  const money = String(home!.fasteignamat).replace(
    /\B(?=(\d{3})+(?!\d))/gu,
    ".",
  );
  await expect(page.locator("#fasteignamat")).toContainText(
    "fasteignaskrá Reykjavíkurborgar",
  );
  await expect(page.getByTestId("overview")).toContainText(money);
  await page.getByTestId("overview-sources").locator("summary").click();
  await expect(page.getByTestId("overview-sources")).toContainText(
    "Landupplýsingakerfi Reykjavíkur",
  );
  await expect(page.getByTestId("overview-sources")).toContainText(
    "Fasteignamat og brunabótamat: fasteignaskrá Reykjavíkurborgar",
  );
  // Every section link has a target.
  for (const href of await page
    .getByTestId("section-nav")
    .locator("a")
    .evaluateAll((a) => a.map((x) => x.getAttribute("href")))) {
    await expect(page.locator(href!)).toHaveCount(1);
  }
});
