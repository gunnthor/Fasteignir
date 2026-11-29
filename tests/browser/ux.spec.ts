import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
test.beforeEach(async ({ page }) => {
  await page.route("https://tile.openstreetmap.org/**", (r) =>
    r.fulfill({
      contentType: "image/png",
      body: readFileSync("tests/fixtures/neutral-tile.png"),
    }),
  );
});
test("grouped navigation: dropdowns by mouse and keyboard, current section, footer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto("/samanburdur");
  const market = page.getByRole("button", { name: "Markaðurinn" });
  // The section of the current page is marked on its group.
  await expect(page.locator(".nav-group.current")).toContainText("Markaðurinn");
  await market.click();
  await expect(market).toHaveAttribute("aria-expanded", "true");
  const menu = page.locator("#nav-markadur");
  await expect(menu).toBeVisible();
  await expect(
    menu.getByRole("link", { name: /^Bera saman svæði/ }),
  ).toHaveAttribute("aria-current", "page");
  // Every analysis page is reachable, including composition.
  await expect(menu.getByRole("link")).toHaveCount(5);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(market).toBeFocused();
  // Keyboard: open with Enter, follow a link.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.locator("#nav-eignir")).toBeVisible();
  await page
    .locator("#nav-eignir")
    .getByRole("link", { name: /^Hvað fæ ég fyrir peninginn/ })
    .click();
  await expect(page).toHaveURL(/\/kaupgeta(\?|$)/);
  await expect(page.locator("#nav-eignir")).toBeHidden();
  await expect(page.locator(".nav-group.current")).toContainText("Eignir");
  // A click outside closes an open menu.
  await page.getByRole("button", { name: "Markaðurinn" }).click();
  await page.locator("h1").click();
  await expect(page.locator("#nav-markadur")).toBeHidden();
  const footer = page.locator(".site-footer");
  await expect(
    footer.getByRole("link", { name: "Samsetning sölu" }),
  ).toHaveAttribute("href", "/samsetning");
});
test("mobile: menu lists every page, home explains itself and offers entry points", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  const intro = page.locator(".intro-in-details");
  await expect(
    intro.getByRole("heading", { name: "Hvað seljast heimilin á?" }),
  ).toBeVisible();
  await expect(intro).toContainText("ekki ásett verð");
  await expect(
    intro.getByRole("link", { name: /^Verðmeta eignina mína/ }),
  ).toBeVisible();
  // The filter drawer has a title and its own close button.
  await page.getByRole("button", { name: "Síur", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Síur" })).toBeVisible();
  await page.getByRole("button", { name: "Loka síum" }).click();
  await expect(page.locator("#filters")).toBeHidden();
  const menu = page.getByRole("button", { name: "Valmynd" });
  await menu.click();
  const nav = page.locator("#site-nav");
  await expect(nav).toBeVisible();
  for (const name of [
    /^Eignaleit/,
    /^Vöktunarkort/,
    /^Markaðsyfirlit/,
    /^Bera saman svæði/,
    /^Svæðasíður/,
    /^Samsetning sölu/,
    /^Nýskráðar sölur/,
    /^Hvað fæ ég fyrir peninginn/,
    /^Sölusaga eignar/,
    /^Verðmat$/,
    /^Um gögnin$/,
  ])
    await expect(nav.getByRole("link", { name })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(nav).toBeHidden();
  await expect(menu).toBeFocused();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("journey: property history → automatic valuation → surrounding market", async ({
  page,
}) => {
  await page.goto("/eign/2288769");
  await expect(page.locator(".breadcrumb")).toContainText("Sölusaga eignar");
  await expect(
    page.getByRole("link", { name: /Nýlegar sölur í 105 á korti/ }),
  ).toHaveAttribute("href", "/?postcode=105");
  await page.getByRole("link", { name: /Verðmeta eignina/ }).click();
  await expect(page).toHaveURL(/\/verdmat\?property=2288769/);
  // A property opened by fastanúmer is unambiguous: the estimate runs at once.
  // Wait for a real outcome, not the explanatory placeholder shown first.
  const outcome = page
    .locator(".estimate-result")
    .or(page.getByRole("heading", { name: "Gögnin eru of veik" }));
  await expect(outcome.first()).toBeVisible({ timeout: 15000 });
  if (await page.locator(".estimate-result").count()) {
    const links = page.getByRole("navigation", { name: "Skoða nánar" });
    await expect(links.getByRole("link", { name: /á korti/ })).toHaveAttribute(
      "href",
      /postcode=105/,
    );
    await expect(links.getByRole("link", { name: /Sölusaga/ })).toHaveAttribute(
      "href",
      "/eign/2288769",
    );
  } else
    await expect(page.locator(".explanation h2")).toHaveText(
      "Gögnin eru of veik",
    );
});
test("empty search explains itself and recovers; postcodes carry place names", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto("/");
  await expect(page.locator(".area-row").first()).toContainText(
    /^\d{3} [A-ZÁÐÉÍÓÚÝÞÆÖ]/,
  );
  await page.getByRole("textbox", { name: /Leita að/ }).fill("Zzzyxgata");
  await expect(page.getByText("Engar sölur fundust")).toBeVisible();
  await page.getByRole("button", { name: "Hreinsa leit" }).first().click();
  await expect(page.getByText("Engar sölur fundust")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: /Leita að/ })).toHaveValue("");
});
test("market tables start short, median is explained, 404 is Icelandic", async ({
  page,
}) => {
  await page.goto("/markadur?months=0");
  await expect(page.locator("h1")).toHaveText("Markaðurinn, í samhengi.");
  // The map's own intro is not repeated next to the market heading.
  await expect(page.getByText("Hvað seljast heimilin á?")).toHaveCount(0);
  const monthly = page.locator("article", {
    has: page.getByRole("heading", { name: "Mánaðarleg gögn og úrtaksstærð" }),
  });
  // The all-period query takes a few seconds on a cold server.
  await expect(monthly.locator("tbody tr")).toHaveCount(12, { timeout: 15000 });
  await monthly.getByRole("button", { name: /Sýna alla/ }).click();
  expect(await monthly.locator("tbody tr").count()).toBeGreaterThan(12);
  await page.locator(".hero-stat summary").first().click();
  await expect(page.locator(".explain-body").first()).toContainText(
    "helmingur sala",
  );
  const missing = await page.goto("/ekki-til");
  expect(missing?.status()).toBe(404);
  await expect(page.locator("h1")).toHaveText("Þessi síða fannst ekki");
});
