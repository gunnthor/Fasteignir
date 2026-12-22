// Session 7: advertisements in full (D31, migration 0018) — the advertisement
// page /auglysingar/[id] with photos, description and facts, photo cards and
// feature filters on /auglysingar, and /eignaleit linking to the page. Needs a
// server with DATABASE_URL whose database has advertisements whose page the
// listing_details job has read. Creates only an e2e-s7-*@example.test user
// and deletes it after. Set SCREENSHOT_DIR to keep screenshots.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { hashPassword } from "../../lib/auth/crypto";

const url = process.env.DATABASE_URL;
test.skip(!url, "DATABASE_URL not set");
const email = `e2e-s7-${Date.now()}@example.test`;
const password = "prófunar-lykilorð-1";
const shots = process.env.SCREENSHOT_DIR;
let db: pg.Pool;
let ad: {
  listing_id: number;
  url: string;
  photos: number;
  description: string;
  fastnum: string | null;
} | null = null;
let garage: number | null = null;

test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: url, max: 2 });
  await db.query(
    "INSERT INTO app.users (email, role, password_hash, password_changed_at) VALUES ($1, 'user', $2, now())",
    [email, await hashPassword(password)],
  );
  const r = await db.query(
    `SELECT l.listing_id, l.url, array_length(d.images, 1) AS photos, d.description, d.source_fastnum AS fastnum
     FROM core.listings l JOIN core.listing_details d USING (listing_id)
     WHERE NOT l.fixture AND l.status = 'active' AND d.content_hash IS NOT NULL
       AND array_length(d.images, 1) >= 3 AND length(d.description) > 200
     ORDER BY l.listing_id DESC LIMIT 1`,
  );
  ad = r.rows[0] ?? null;
  const g = await db.query(
    `SELECT count(*)::int AS n FROM core.listing_details d JOIN core.listings l USING (listing_id)
     WHERE l.status = 'active' AND NOT l.fixture AND 'Bílskúr' = ANY(d.features)`,
  );
  garage = g.rows[0].n;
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
    new RegExp(`${next.replace(/[?]/g, "\\?")}$`, "u"),
  );
}

test("the advertisement page needs sign-in", async ({ page }) => {
  test.skip(!ad, "no advertisement with a read page");
  await page.goto(`/auglysingar/${ad!.listing_id}`);
  await expect(page).toHaveURL(/\/innskraning\?next=/u);
});

test("advertisement page: photos, description and facts", async ({ page }) => {
  test.skip(!ad, "no advertisement with a read page");
  await signIn(page, `/auglysingar/${ad!.listing_id}`);
  const gallery = page.getByTestId("ad-gallery");
  await expect(gallery).toBeVisible();
  const main = gallery.locator("img").first();
  await expect(main).toHaveAttribute("src", /^https:\/\//u);
  await expect(main).toHaveAttribute("referrerpolicy", "no-referrer");
  await expect(gallery).toContainText(`1 / ${ad!.photos}`);
  await gallery.getByRole("button", { name: "Næsta mynd" }).click();
  await expect(gallery).toContainText(`2 / ${ad!.photos}`);
  await gallery.getByRole("button", { name: "Mynd 3", exact: true }).click();
  await expect(gallery).toContainText(`3 / ${ad!.photos}`);
  // Loaded, not broken.
  await expect
    .poll(() => main.evaluate((i: HTMLImageElement) => i.naturalWidth))
    .toBeGreaterThan(100);
  const first = ad!.description.split("\n").find((l) => l.trim().length > 20)!;
  await expect(page.getByTestId("ad-description")).toContainText(
    first.trim().slice(0, 40),
  );
  if (ad!.fastnum)
    await expect(page.getByTestId("ad-facts")).toContainText(`F${ad!.fastnum}`);
  await expect(page.getByTestId("ad-source-link")).toHaveAttribute(
    "href",
    ad!.url,
  );
  if (shots)
    await page.screenshot({ path: `${shots}/ad-page.png`, fullPage: true });
  // Full screen and back.
  await gallery.getByRole("button", { name: "Stækka myndir" }).click();
  await page.keyboard.press("ArrowRight");
  await expect(gallery).toContainText(`4 / ${ad!.photos}`);
  if (shots) await page.screenshot({ path: `${shots}/ad-full.png` });
  await page.keyboard.press("Escape");
  await expect(
    gallery.getByRole("button", { name: "Stækka myndir" }),
  ).toBeVisible();
});

test("photo cards, thumbnails and feature filters", async ({ page }) => {
  test.skip(!ad, "no advertisement with a read page");
  await signIn(page, "/auglysingar?synd=myndir");
  const cards = page.getByTestId("listing-cards");
  await expect(cards.locator("li").first()).toBeVisible();
  await expect(cards.locator("img").first()).toHaveAttribute(
    "src",
    /^https:\/\//u,
  );
  if (shots)
    await page.screenshot({ path: `${shots}/cards.png`, fullPage: true });
  await cards.locator("a").first().click();
  await expect(page).toHaveURL(/\/auglysingar\/\d+$/u);
  await expect(page.getByTestId("ad-page")).toBeVisible();

  // The list has a thumbnail and links to the advertisement page.
  await page.goto("/auglysingar");
  const rows = page.getByTestId("listing-results").locator("tbody tr");
  await expect(rows.first().getByTestId("ad-link")).toHaveAttribute(
    "href",
    /^\/auglysingar\/\d+$/u,
  );
  await expect(rows.first().locator("img").first()).toHaveAttribute(
    "src",
    /^https:\/\//u,
  );

  // Garage: every certain result lists it on its advertisement page.
  test.skip(!garage, "no advertisement lists a garage");
  await page.goto("/auglysingar?eiginleiki=bilskur&synd=myndir");
  await expect(page.getByTestId("result-summary")).toContainText("eign");
  await expect(page.getByRole("checkbox", { name: "Bílskúr" })).toBeChecked();
  await page.getByTestId("listing-cards").locator("a").first().click();
  await expect(page.getByTestId("ad-features")).toContainText("Bílskúr");
});

test("Eignaleit opens the advertisement page", async ({ page }) => {
  test.skip(!ad, "no advertisement with a read page");
  await signIn(page, "/eignaleit");
  const card = page.locator("a.listing-card").first();
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toHaveAttribute("href", /^\/auglysingar\/\d+$/u);
  await expect(card.locator("img")).toHaveAttribute("src", /^https:\/\//u);
  if (shots) await page.screenshot({ path: `${shots}/eignaleit.png` });
});
