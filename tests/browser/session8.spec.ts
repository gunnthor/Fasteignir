// Session 8: the property page as one overview (§19, D33): "Yfirlit" with the
// estimate, last sale, assessment, characteristics, maintenance need and
// works, a map, comparables, maintenance parts, the neighbourhood and
// following; advertisement data (photo, asking price, ad history, nearby
// advertisements) only when signed in. Needs a server with DATABASE_URL
// whose database has advertisements matched to units with their page read
// (listing_details). Also the administration's import batches (Innlestrar)
// and run history filters and drill-down (§21). Creates only e2e-s8-*@
// example.test users and deletes them after. Set SCREENSHOT_DIR to keep
// screenshots.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { hashPassword } from "../../lib/auth/crypto";

const url = process.env.DATABASE_URL;
test.skip(!url, "DATABASE_URL not set");
const email = `e2e-s8-${Date.now()}@example.test`;
const adminEmail = `e2e-s8-admin-${Date.now()}@example.test`;
const password = "prófunar-lykilorð-1";
const shots = process.env.SCREENSHOT_DIR;
let db: pg.Pool;
// A unit with an active, matched advertisement whose page was read, in the
// register, with a located staðfang (it may have more than one advertisement).
let target: { fastnum: string; listing_id: number } | null = null;

test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: url, max: 2 });
  await db.query(
    "INSERT INTO app.users (email, role, password_hash, password_changed_at) VALUES ($1, 'user', $2, now())",
    [email, await hashPassword(password)],
  );
  await db.query(
    "INSERT INTO app.users (email, role, password_hash, password_changed_at) VALUES ($1, 'admin', $2, now())",
    [adminEmail, await hashPassword(password)],
  );
  const r = await db.query(
    `SELECT l.fastnum, l.listing_id FROM core.listings l
     JOIN core.listing_details d USING (listing_id)
     JOIN core.property_units u ON u.fastnum = l.fastnum
     JOIN core.addresses a ON a.heinum = u.heinum
     WHERE NOT l.fixture AND l.status = 'active' AND l.current_price > 0
       AND l.match_status IN ('auto_accepted', 'accepted')
       AND d.content_hash IS NOT NULL AND array_length(d.images, 1) >= 1
       AND a.geom IS NOT NULL AND u.property_type IN ('apartment', 'house')
       AND EXISTS (SELECT 1 FROM core.transaction_properties tp WHERE tp.fastnum = l.fastnum)
     ORDER BY l.listing_id DESC LIMIT 1`,
  );
  target = r.rows[0] ?? null;
});
test.afterAll(async () => {
  await db.query(
    "DELETE FROM app.audit_log WHERE user_id IN (SELECT user_id FROM app.users WHERE email = ANY($1))",
    [[email, adminEmail]],
  );
  await db.query("DELETE FROM app.users WHERE email = ANY($1)", [
    [email, adminEmail],
  ]);
  await db.end();
});

async function signIn(page: Page, next: string, as = email) {
  await page.goto(`/innskraning?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Netfang").fill(as);
  await page.getByLabel("Lykilorð", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Skrá inn" }).click();
  await expect(page).toHaveURL(
    new RegExp(`${next.replace(/[/?]/gu, "\\$&")}$`, "u"),
  );
}

test("signed out: the overview, comparables, maintenance and nearby sales, no advertisement data", async ({
  page,
}) => {
  test.skip(!target, "no matched advertisement with a read page");
  await page.goto(`/eign/${target!.fastnum}`);
  const overview = page.getByTestId("overview");
  await expect(overview).toBeVisible();
  await expect(page.getByTestId("overview-estimate")).toContainText(
    /kr\.|Ekkert mat/u,
  );
  await expect(page.getByTestId("overview-last-sale")).toContainText("kr.");
  await expect(page.getByTestId("overview-facts")).toContainText(/m²/u);
  // No photo, asking price or advertisement history signed out (D33).
  await expect(page.getByTestId("overview-photo")).toHaveCount(0);
  await expect(page.getByTestId("overview-asking")).toHaveCount(0);
  await expect(page.getByTestId("ad-history")).toHaveCount(0);
  await expect(page.getByTestId("asking-gap")).toHaveCount(0);
  await expect(
    page.getByText("til að sjá söluauglýsingar eignarinnar"),
  ).toBeVisible();
  await expect(page.getByTestId("nearby-listings")).toHaveCount(0);
  await expect(page.getByText("Auglýst til sölu")).toHaveCount(0);
  // The map loads with the property and nearby sales.
  await expect(page.getByTestId("property-map")).toHaveAttribute(
    "data-ready",
    "true",
    { timeout: 20_000 },
  );
  // Comparables (or the reason there are none) and maintenance parts.
  await expect(page.locator("#sambaerilegar")).toBeVisible();
  const comparables = page.getByTestId("comparables");
  if (await comparables.count())
    await expect(
      comparables.locator("tbody tr").first().getByRole("link"),
    ).toHaveAttribute("href", /^\/eign\/\d{7}$/u);
  await expect(page.getByTestId("maintenance-parts")).toContainText(
    /Kominn á tíma|Innan 5 ára|Innan 10 ára|Síðar/u,
  );
  // Every navigation link has its section; Yfirlit comes first.
  const nav = page.getByTestId("section-nav").getByRole("link");
  await expect(nav.first()).toHaveText("Yfirlit");
  for (const href of await nav.evaluateAll((a) =>
    a.map((x) => x.getAttribute("href")!),
  ))
    await expect(page.locator(href)).toHaveCount(1);
  await expect(
    page.getByText("Skráðu þig inn til að fylgjast með"),
  ).toBeVisible();
  if (shots)
    await page.screenshot({
      path: `${shots}/s8-eign-signed-out.png`,
      fullPage: true,
    });
});

test("signed in: photo, asking price, advertisement history and following", async ({
  page,
}) => {
  test.skip(!target, "no matched advertisement with a read page");
  await signIn(page, `/eign/${target!.fastnum}`);
  const photo = page.getByTestId("overview-photo");
  await expect(photo).toBeVisible();
  await expect(photo).toHaveAttribute("referrerpolicy", "no-referrer");
  const asking = page.getByTestId("overview-asking");
  await expect(asking).toContainText("Ásett verð");
  await expect(asking).toContainText("kr.");
  await expect(
    asking.getByRole("link", { name: "Skoða auglýsinguna →" }),
  ).toHaveAttribute("href", /^\/auglysingar\/\d+$/u);
  await expect(page.getByTestId("ad-history")).toBeVisible();
  await expect(page.getByTestId("overview-sources")).toContainText(
    /auglýsing tengd (með fastanúmeri|eftir heimilisfangi)/u,
  );
  // Follow from the Vöktun section.
  await page.getByRole("button", { name: "Fylgjast með eigninni" }).click();
  await expect(
    page.getByRole("link", { name: "Þú fylgist með þessari eign" }),
  ).toBeVisible();
  if (shots)
    await page.screenshot({
      path: `${shots}/s8-eign-signed-in.png`,
      fullPage: true,
    });
});

test("the overview fits a phone screen", async ({ browser }) => {
  test.skip(!target, "no matched advertisement with a read page");
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const page = await ctx.newPage();
  await page.goto(`/eign/${target!.fastnum}`);
  await expect(page.getByTestId("overview")).toBeVisible();
  const [scroll, width] = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    window.innerWidth,
  ]);
  expect(scroll).toBeLessThanOrEqual(width);
  await ctx.close();
});

test("administration: import batches with their checks, and runs filtered, sorted and opened", async ({
  page,
}) => {
  // Not for visitors without a session.
  await page.goto("/kerfisstjorn/innlestrar");
  await expect(page).toHaveURL(/\/innskraning\?next=/u);

  await signIn(page, "/kerfisstjorn/innlestrar", adminEmail);
  await expect(page.getByRole("heading", { name: "Innlestrar" })).toBeVisible();
  const batches = page.getByTestId("batches");
  test.skip(!(await batches.count()), "no import batches in this database");
  await batches.getByRole("row").nth(1).getByRole("link").first().click();
  const detail = page.getByTestId("batch-detail");
  await expect(detail).toBeVisible();
  await expect(detail).toContainText("SHA-256");
  await expect(
    detail.getByRole("heading", { name: "Afstemmingar" }),
  ).toBeVisible();
  // From the batch to the run that loaded it.
  const run = detail.getByRole("link", { name: /^#\d+$/u });
  if (await run.count()) {
    await run.click();
    await expect(page.getByTestId("run-detail")).toBeVisible();
    await expect(page.getByTestId("run-detail")).toContainText("Hófst");
  }

  // Filter the run history by status; every row then has that status.
  await page.goto("/kerfisstjorn/keyrslur");
  await page.getByLabel("Staða").selectOption("succeeded");
  await page.getByRole("button", { name: "Sía" }).click();
  await expect(page).toHaveURL(/stada=succeeded/u);
  const rows = page.getByTestId("runs").locator("tbody tr");
  const n = await rows.count();
  for (let i = 0; i < Math.min(n, 10); i++)
    await expect(rows.nth(i)).toContainText("Tókst");
  // Sorting by duration keeps the filter.
  await page.getByTestId("runs").getByRole("link", { name: "Tími" }).click();
  await expect(page).toHaveURL(
    /stada=succeeded.*rada=timi|rada=timi.*stada=succeeded/u,
  );
  await expect(
    page.getByTestId("runs").getByRole("columnheader", { name: /Tími/u }),
  ).toHaveAttribute("aria-sort", "descending");
  if (shots)
    await page.screenshot({
      path: `${shots}/s8-keyrslur.png`,
      fullPage: true,
    });
});

test("market: quarterly and annual development, in today's money with a database", async ({
  page,
}) => {
  await page.goto("/markadur?months=120");
  const panel = page.getByTestId("period-development");
  await expect(panel).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "10 ár" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(panel.locator("tbody tr").first()).toContainText(/ársfj\./u);
  await panel.getByRole("button", { name: "Ár", exact: true }).click();
  await expect(panel.locator("tbody tr").first()).toContainText(/^\d{4}/u);
  // Ten years of sales: at least ten year rows (the first ones partial).
  expect(await panel.locator("tbody tr").count()).toBeGreaterThanOrEqual(10);
  await expect(
    panel.getByRole("columnheader", { name: "Raunverð / m²" }),
  ).toBeVisible();
});
