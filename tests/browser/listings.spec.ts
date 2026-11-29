import { test, expect } from "@playwright/test";

// Listings are collected manually (npm run listings), so CI may have none:
// the page must render either way.
test("eignaleit renders, filters and keeps state in the URL", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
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
  await expect(first).toHaveAttribute(
    "href",
    /fasteignir\.visir\.is\/property\/\d+/,
  );
  await page.reload();
  await expect(page.getByLabel("Hámarksverð í milljónum")).toHaveValue("60");
  expect(errors).toEqual([]);
});

test("eignaleit fits a phone in dark mode", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await page.goto("/eignaleit");
  await page.waitForLoadState("networkidle");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
