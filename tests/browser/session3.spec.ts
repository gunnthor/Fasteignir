// Saved advertisement searches, estimates next to asking prices, comparable
// exclusion and own assumptions on /verdmat, valuation history on /eign and
// purchase details on Mínar eignir. Needs a server with DATABASE_URL whose
// database has listings and a valuations_refresh run (migrations 0012–0014).
// Creates and deletes only its own e2e-s3-*@example.test users.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { createInvitation } from "../../lib/auth/accounts";

const url = process.env.DATABASE_URL;
test.skip(!url, "DATABASE_URL not set");
const stamp = Date.now();
let db: pg.Pool;
let n = 0;
let valued = ""; // a unit with an available estimate

test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: url, max: 2 });
  const r = await db.query<{ fastnum: string }>(
    `SELECT fastnum FROM analytics.property_valuations WHERE available
     ORDER BY valued_on DESC, comparables DESC, fastnum LIMIT 1`,
  );
  valued = r.rows[0]?.fastnum ?? "";
});
test.afterAll(async () => {
  const own = `e2e-s3-%-${stamp}@example.test`;
  await db.query("DELETE FROM app.invitations WHERE email LIKE $1", [own]);
  await db.query("DELETE FROM app.users WHERE email LIKE $1", [own]);
  await db.end();
});

async function signIn(page: Page) {
  const token = await createInvitation(
    db,
    `e2e-s3-${n++}-${stamp}@example.test`,
    "user",
    null,
  );
  await page.goto(`/innskraning/bod/${token}`);
  await page
    .getByLabel("Lykilorð (minnst 10 stafir)")
    .fill("prófunar-lykilorð-1");
  await page.getByLabel("Lykilorð aftur").fill("prófunar-lykilorð-1");
  await page.getByRole("button", { name: "Stofna aðgang" }).click();
  await expect(page).toHaveURL(/\/minar-eignir$/u);
}

test("advertisement search: estimates, saving a search, Mínar eignir lists it", async ({
  page,
}) => {
  await signIn(page);
  // No filters: nothing to save yet.
  await page.goto("/auglysingar");
  await expect(page.getByTestId("save-search")).toHaveCount(0);
  await page.goto("/auglysingar?undir_mati=1&rada=undir_mati");
  const rows = page.getByTestId("listing-results").locator("tbody tr");
  expect(await rows.count()).toBeGreaterThan(0);
  // Every certain match has an estimate above its asking price.
  const first = rows.first();
  await expect(first.locator("td").nth(5)).toContainText(/miðað við mat/u);
  await expect(first.locator("td").nth(5)).toContainText(/-\d/u);

  await page.goto("/auglysingar?pnr=105&verd_til=60");
  const save = page.getByTestId("save-search");
  await save.locator("summary").click();
  await expect(save.getByLabel("Heiti")).toHaveValue(/105/u);
  await save.getByLabel("Heiti").fill("Ódýrt í 105");
  await save.getByLabel("Tíðni").selectOption("weekly");
  await save.getByRole("button", { name: "Vista leit" }).click();
  await expect(save.getByRole("status")).toContainText("Leitin er vistuð");

  await page.goto("/minar-eignir");
  const link = page.getByRole("link", { name: "Ódýrt í 105" });
  await expect(link).toHaveAttribute(
    "href",
    "/auglysingar?pnr=105&verd_til=60",
  );
  await expect(
    page.locator("tr", { has: link }).getByLabel("Tíðni"),
  ).toHaveValue("weekly");
});

test("Mínar eignir: estimate, purchase details and maintenance link", async ({
  page,
}) => {
  test.skip(!valued, "no valued unit in this database");
  await signIn(page);
  await page.getByLabel("Fastanúmer").fill(valued);
  await page.getByRole("button", { name: "Bæta við" }).click();
  await expect(page.getByText("Eign bætt við.")).toBeVisible();
  const row = page.locator("tbody tr", { hasText: valued }).first();
  await expect(row).toContainText(/\d{1,3}(\.\d{3})+ kr\./u);

  const details = page.getByTestId("property-details").first();
  await details.locator("summary").click();
  await details.getByLabel("Kaupverð (kr.)").fill("10.000.000");
  await details.getByLabel("Kaupdagur").fill("2010-06-01");
  await details.getByLabel("Eignarhlutur (%)").fill("50");
  await details.getByLabel("Athugasemdir (aðeins þú sérð þær)").fill("Prófun");
  await details.getByRole("button", { name: "Vista" }).click();
  await expect(details.getByRole("status")).toContainText("Vistað");
  await page.reload();
  const again = page.getByTestId("property-details").first();
  await expect(again.locator("summary")).toContainText("nafnverðsbreyting +");
  await again.locator("summary").click();
  await expect(again).toContainText("Þinn hlutur (50%)");
  await expect(
    again.getByRole("link", { name: /viðhaldsáætlun/iu }),
  ).toHaveAttribute("href", `/vidhald?fastnum=${valued}`);
  // Bad input is refused with a message.
  await again.getByLabel("Eignarhlutur (%)").fill("150");
  await again.getByRole("button", { name: "Vista" }).click();
  await expect(again.getByRole("alert")).toContainText("0–100");
});

test("property page shows the valuation history", async ({ page }) => {
  test.skip(!valued, "no valued unit in this database");
  await page.goto(`/eign/${valued}`);
  await expect(
    page.getByRole("heading", { name: /Verðmatssaga/u }),
  ).toBeVisible();
  await expect(page.getByText(/Nýjasta mat \(/u)).toBeVisible();
});

test("valuation: exclude a comparable and add own assumptions", async ({
  page,
}) => {
  test.skip(!valued, "no valued unit in this database");
  await page.goto(`/verdmat?property=${valued}`);
  const result = page.locator(".estimate-result");
  await expect(result).toBeVisible({ timeout: 20_000 });
  const exclude = page.getByRole("checkbox", { name: /^Útiloka / }).first();
  await exclude.check();
  await page.getByRole("button", { name: "Reikna aftur án 1 sölu" }).click();
  const rerun = page.locator(".comparables .before-after");
  await expect(rerun).toContainText("Án útilokaðra");
  await expect(rerun).toContainText(/m\.kr\./u);
  // Own assumptions: shown apart from the data-based estimate.
  const own = page.getByTestId("own-assumptions");
  await expect(own.locator(".before-after")).toHaveCount(0);
  await own.getByLabel("Endurnýjað eldhús (m.kr.)").fill("2,5");
  await own.getByLabel("Væntanlegt meiriháttar viðhald (m.kr.)").fill("−4");
  await expect(own.locator(".before-after")).toContainText(
    "Með þínum forsendum",
  );
  await expect(own).toContainText("Endurnýjað eldhús +2,5");
  await expect(own).toContainText("Væntanlegt meiriháttar viðhald −4");
  await own.getByLabel("Nýtt þak (m.kr.)").fill("abc");
  await expect(own.getByRole("alert")).toContainText("Nýtt þak");
});
