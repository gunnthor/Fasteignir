// Session 9: the blended estimate (D36) — comparables and the trained trees
// by geometric mean on /verdmat, /eign and the stored valuation history,
// with both parts shown beside it (D38) — and the property's price
// development against the area index on /eign (§19). Needs a server with DATABASE_URL whose database has a trained model
// (job valuation_model_train) and ensemble-v3 valuations (valuations_refresh);
// skipped otherwise. Read-only: creates no users.
import { expect, test } from "@playwright/test";
import pg from "pg";

const url = process.env.DATABASE_URL;
test.skip(!url, "DATABASE_URL not set");
let db: pg.Pool;
let modelId: number | null = null;
// A unit with a stored ensemble valuation that the site's property index knows.
let target: {
  propertyId: string;
  postcode: string;
  type: string;
  area: number;
  rooms: number;
  built: number;
} | null = null;

test.beforeAll(async ({ request }) => {
  db = new pg.Pool({ connectionString: url, max: 2 });
  const m = await db.query<{ model_id: string }>(
    "SELECT model_id FROM analytics.valuation_models WHERE name = 'forest-v2' ORDER BY trained_on DESC, model_id DESC LIMIT 1",
  );
  modelId = m.rows[0] ? Number(m.rows[0].model_id) : null;
  const r = await db.query<{ fastnum: string }>(
    `SELECT DISTINCT ON (fastnum) fastnum FROM analytics.property_valuations
     WHERE model = 'ensemble-v3' AND available ORDER BY fastnum, valued_on DESC LIMIT 60`,
  );
  for (const { fastnum } of r.rows) {
    const res = await request.get(`/api/properties?id=${fastnum}`);
    if (!res.ok()) continue;
    const p = (await res.json()).property;
    if (p?.rooms && p?.built && p?.area && !p.bundle) {
      target = p;
      break;
    }
  }
});
test.afterAll(async () => {
  await db?.end();
});

test("the estimate API blends comparables and trees with the newest model", async ({
  request,
}) => {
  test.skip(!modelId || !target, "no trained model or valued unit");
  const t = target!;
  const q = new URLSearchParams({
    propertyId: t.propertyId,
    postcode: t.postcode,
    type: t.type,
    area: String(t.area),
    rooms: String(t.rooms),
    built: String(t.built),
  });
  const e = await (await request.get(`/api/estimate?${q}`)).json();
  expect(e.available).toBe(true);
  expect(e.blend.model).toBe("ensemble-v3");
  expect(e.blend.modelId).toBe(modelId);
  // Weighted geometric mean (D42: comparables 10 %).
  const w = e.blend.weight;
  expect(w).toBe(0.1);
  const geo =
    e.blend.comparables.central ** w * e.blend.trees.central ** (1 - w);
  expect(Math.abs(e.central - geo)).toBeLessThan(2);
  expect(e.low).toBeLessThan(e.central);
  expect(e.high).toBeGreaterThan(e.central);
  // The evidence is the ensemble's backtest, with the comparables alone.
  expect(e.backtest.baseline.medianAbsolutePercentageError).toBeGreaterThan(
    e.backtest.medianAbsolutePercentageError,
  );
  // Each of the three methods with its own backtest (D38).
  expect(Object.keys(e.backtest.methods).sort()).toEqual([
    "comparables",
    "ensemble",
    "forest",
  ]);
  expect(e.backtest.methods.ensemble.medianAbsolutePercentageError).toBe(
    e.backtest.medianAbsolutePercentageError,
  );
  // Another lookback is the comparables alone (not what was backtested).
  q.set("lookback", "36");
  const other = await (await request.get(`/api/estimate?${q}`)).json();
  expect(other.blend).toBeNull();
});

test("/verdmat shows the blended estimate beside both parts", async ({
  page,
}) => {
  test.skip(!modelId || !target, "no trained model or valued unit");
  await page.goto(`/verdmat?property=${target!.propertyId}`);
  await expect(
    page.getByText("VERÐBIL ÚR SAMBÆRILEGUM SÖLUM OG VERÐLÍKANI"),
  ).toBeVisible();
  // D38: the combination in use and both parts, each with its range and
  // how it did in the backtest.
  const parts = page.getByTestId("blend-parts");
  await expect(parts.locator("tbody tr")).toHaveCount(3);
  await expect(parts.locator("tr.in-use")).toContainText("Samsett mat (notað)");
  await expect(parts).toContainText("Sambærilegar sölur");
  await expect(parts).toContainText("Verðlíkan (slembiskógur)");
  await expect(parts).toContainText("Skekkja í prófun");
  await expect(parts).toContainText("4,4%"); // the forest's backtest error
  await expect(page.locator(".backtest")).toContainText(
    "Sambærilegar sölur einar",
  );
  // The comparables stay on screen as the evidence.
  await expect(page.getByText("Sölurnar á bak við matið")).toBeVisible();
});

test("/eign: price development against the index, and the method of each stored estimate", async ({
  page,
}) => {
  test.skip(!modelId || !target, "no trained model or valued unit");
  await page.goto(`/eign/${target!.propertyId}`);
  const dev = page.getByTestId("price-development");
  // Units without a single-unit sale with an index month have no chart.
  if (await dev.count()) {
    await expect(dev).toContainText("Ef eignin hefði fylgt vísitölunni");
    await dev.getByText("Sýna sem töflu").click();
    await expect(dev.getByTestId("price-development-table")).toContainText(
      "Eftir vísitölu",
    );
  }
  await page.getByTestId("overview-sources").locator("summary").click();
  await expect(page.getByTestId("overview-sources")).toContainText("verðlíkan");
  // D38: both parts beside the stored combined estimate.
  await expect(page.getByTestId("overview-methods")).toContainText(
    "sambærilegar sölur",
  );
  await expect(page.getByTestId("overview-methods")).toContainText("verðlíkan");
  const history = page.getByTestId("valuation-history");
  if (await history.count()) {
    await expect(history).toContainText("Samsett");
    await expect(history).toContainText("Úr verðlíkani");
  }
});
