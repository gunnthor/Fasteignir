import { test, expect, type Page } from "@playwright/test";
import pg from "pg";
import { createInvitation } from "../../lib/auth/accounts";

// Without a database the listings come from the snapshot file (npm run
// listings) and the page is public; with one they come from listings_sync and
// need sign-in (D28). CI may have no listings: the page must render either way.
const url = process.env.DATABASE_URL;
const stamp = Date.now();
let db: pg.Pool | null = null;
let n = 0;
test.beforeAll(() => {
  if (url) db = new pg.Pool({ connectionString: url, max: 2 });
});
test.afterAll(async () => {
  if (!db) return;
  const own = `e2e-eignaleit-%-${stamp}@example.test`;
  await db.query("DELETE FROM app.invitations WHERE email LIKE $1", [own]);
  await db.query("DELETE FROM app.users WHERE email LIKE $1", [own]);
  await db.end();
});

async function signInIfNeeded(page: Page) {
  if (!db) return;
  const token = await createInvitation(
    db,
    `e2e-eignaleit-${n++}-${stamp}@example.test`,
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

test("eignaleit from the database needs sign-in", async ({ page }) => {
  test.skip(!url, "DATABASE_URL not set");
  await page.goto("/eignaleit?maxPrice=60");
  await expect(page).toHaveURL(
    /\/innskraning\?next=%2Feignaleit%3FmaxPrice%3D60/u,
  );
  const response = await page.request.get("/api/listings");
  expect(response.status()).toBe(401);
});

test("eignaleit renders, filters and keeps state in the URL", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await signInIfNeeded(page);
  await page.goto("/eignaleit");
  await expect(page.getByRole("heading", { name: "Eignaleit" })).toBeVisible();
  // Eignaleit sits in the "Til sölu" menu, which is marked as current.
  await expect(page.locator(".nav-group.current")).toContainText("Til sölu");
  await expect(
    page.locator('#nav-til-solu a[href="/eignaleit"]'),
  ).toHaveAttribute("aria-current", "page");
  const response = await page.request.get("/api/listings");
  expect(response.ok()).toBe(true);
  const { listings } = await response.json();
  await expect(page.locator(".loading-pill")).toHaveCount(0, {
    timeout: 20_000,
  });
  if (!listings.length) {
    await expect(page.getByText("npm run listings")).toBeVisible();
    return;
  }
  await page.getByLabel("Aðeins eignir á kortasvæði").uncheck();
  const count = page.getByTestId("listing-count");
  const all = Number((await count.textContent())!.replace(/\./g, ""));
  expect(all).toBe(listings.length);
  await page.getByLabel("Hámarksverð í milljónum").fill("60");
  await expect(page).toHaveURL(/maxPrice=60/);
  const cheap = Number((await count.textContent())!.replace(/\./g, ""));
  expect(cheap).toBeLessThan(all);
  const first = page.locator(".listing-card").first();
  // Since D31 a card opens the advertisement page on this site.
  await expect(first).toHaveAttribute("href", /^\/auglysingar\/\d+$/);
  await page.reload();
  await expect(page.getByLabel("Hámarksverð í milljónum")).toHaveValue("60");
  expect(errors).toEqual([]);
});

test("eignaleit fits a phone in dark mode", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await signInIfNeeded(page);
  await page.goto("/eignaleit");
  await page.waitForLoadState("networkidle");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
