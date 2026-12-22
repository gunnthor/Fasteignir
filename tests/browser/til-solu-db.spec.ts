// /til-solu from the database (D32): with DATABASE_URL and no Eignavakt store
// (as on the server) the map and list show the advertisements listings_sync
// keeps, for signed-in users only, and a listing opens this site's
// advertisement page. Needs a server started with EIGNAVAKT_DEV=0 and
// LISTINGS_VISIR=0; skips when /api/til-solu answers from a store instead.
// Creates only an e2e-ts-*@example.test user and deletes it after.
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import pg from "pg";
import { hashPassword } from "../../lib/auth/crypto";

const url = process.env.DATABASE_URL;
test.skip(!url, "DATABASE_URL not set");
const email = `e2e-ts-${Date.now()}@example.test`;
const password = "prófunar-lykilorð-1";
const shots = process.env.SCREENSHOT_DIR;
let db: pg.Pool;
let ad: { listing_id: number; id: string } | null = null;

test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: url, max: 2 });
  await db.query(
    "INSERT INTO app.users (email, role, password_hash, password_changed_at) VALUES ($1, 'user', $2, now())",
    [email, await hashPassword(password)],
  );
  const r = await db.query(
    `SELECT l.listing_id::int AS listing_id, l.provider_listing_id AS id
     FROM core.listings l
     WHERE NOT l.fixture AND l.source_code = 'listings_visir' AND l.status = 'active'
       AND l.geom IS NOT NULL AND l.postcode = '105'
     ORDER BY l.last_seen_at DESC, l.listing_id DESC LIMIT 1`,
  );
  ad = r.rows[0] ?? null;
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
  await page.waitForURL((u) => u.pathname === "/til-solu");
}

test("signed out: the page and the feed need sign-in", async ({
  page,
  request,
}) => {
  const r = await request.get("/api/til-solu");
  test.skip(r.status() !== 401, "the feed comes from an Eignavakt store");
  await page.goto("/til-solu");
  await expect(page).toHaveURL(/\/innskraning\?next=%2Ftil-solu/u);
});

test("signed in: advertisements on the map and list, opening our ad page", async ({
  page,
}) => {
  test.skip(!ad, "no located advertisement in 105");
  await page.route("https://tile.openstreetmap.org/**", (r) =>
    r.fulfill({
      contentType: "image/png",
      body: readFileSync("tests/fixtures/neutral-tile.png"),
    }),
  );
  await signIn(page, "/til-solu");
  const feed = await (await page.request.get("/api/til-solu")).json();
  test.skip(
    feed.sources?.[0]?.id !== "visir" || feed.fixture,
    "the feed comes from an Eignavakt store",
  );
  // "stale" when the database's last listings_sync is older than the
  // source's interval (a local database not refreshed for a day): the
  // listings are still served, marked as old.
  expect(["ok", "stale"]).toContain(feed.state);
  expect(feed.listings.length).toBeGreaterThan(100);
  await expect(page.getByText("Engar auglýsingar eru tengdar enn")).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Aðeins listi" }).click();
  await expect(page.locator(".ls-list > *").first()).toBeVisible({
    timeout: 20_000,
  });
  if (shots) await page.screenshot({ path: `${shots}/til-solu-list.png` });

  // A deep link opens the listing; "Skoða auglýsingu" goes to our page.
  await page.goto(`/til-solu?eign=visir:${ad!.id}`);
  const link = page.getByTestId("ad-page-link").first();
  await expect(link).toBeVisible({ timeout: 20_000 });
  await expect(link).toHaveAttribute("href", `/auglysingar/${ad!.listing_id}`);
  if (shots) await page.screenshot({ path: `${shots}/til-solu-detail.png` });
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/auglysingar/${ad!.listing_id}$`));

  // The advertisement history answers from the database too.
  const saga = await (
    await page.request.get(`/api/til-solu/saga?eign=visir:${ad!.id}`)
  ).json();
  expect(saga.items.length).toBe(1);
  expect(saga.items[0].listing.adPage).toBe(`/auglysingar/${ad!.listing_id}`);
});
