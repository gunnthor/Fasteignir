// Session 8: the property page as one overview (§19, D33): "Yfirlit" with the
// estimate, last sale, assessment, characteristics, maintenance need and
// works, a map, comparables, maintenance parts, the neighbourhood and
// following; advertisement data (photo, asking price, ad history, nearby
// advertisements) only when signed in. Needs a server with DATABASE_URL
// whose database has advertisements matched to units with their page read
// (listing_details). Creates only an e2e-s8-*@example.test user and deletes
// it after. Set SCREENSHOT_DIR to keep screenshots.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { hashPassword } from "../../lib/auth/crypto";

const url = process.env.DATABASE_URL;
test.skip(!url, "DATABASE_URL not set");
const email = `e2e-s8-${Date.now()}@example.test`;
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
    "DELETE FROM app.audit_log WHERE user_id IN (SELECT user_id FROM app.users WHERE email = $1)",
    [email],
  );
  await db.query("DELETE FROM app.users WHERE email = $1", [email]);
  await db.end();
});

async function signIn(page: Page, next: string) {
  await page.goto(`/innskraning?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Netfang").fill(email);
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
