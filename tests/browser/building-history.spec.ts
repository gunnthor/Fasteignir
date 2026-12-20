import { expect, test } from "@playwright/test";

// "Saga hússins" on a property page. Works with or without a database:
// without one, only registered contracts, the construction year and a
// nominative search link are shown.
test("building history timeline filters by decade and type and links to Tímarit.is", async ({
  page,
}) => {
  await page.goto("/eign/2013483");
  const section = page.locator(
    "section[aria-labelledby=building-history-title]",
  );
  await expect(
    section.getByRole("heading", { name: /Saga hússins/ }),
  ).toBeVisible();
  const items = section.locator(".timeline-item");
  const total = await items.count();
  expect(total).toBeGreaterThan(1);
  await expect(section.locator(".timeline-construction")).toHaveCount(1);
  await section.getByLabel("Tegund").selectOption("sale");
  const sales = await items.count();
  expect(sales).toBeGreaterThan(0);
  expect(sales).toBeLessThan(total);
  await expect(
    section.locator(".timeline-item:not(.timeline-sale)"),
  ).toHaveCount(0);
  await expect(
    section.getByText(`${sales} af ${total} atburðum`),
  ).toBeVisible();
  await section.getByLabel("Tegund").selectOption("");
  const decade = await section
    .getByLabel("Áratugur")
    .locator("option")
    .nth(1)
    .getAttribute("value");
  await section.getByLabel("Áratugur").selectOption(decade!);
  for (const t of await items.locator("time").allTextContents())
    expect(Math.floor(Number(t.match(/\d{4}/)![0]) / 10) * 10).toBe(
      Number(decade),
    );
  const link = section.getByRole("link", {
    name: /Leita að „Langahlíð 19“ á Tímarit\.is/,
  });
  await expect(link).toHaveAttribute(
    "href",
    "https://timarit.is/search?q=%22Langahl%C3%AD%C3%B0%2019%22&sort=date",
  );
  await expect(link).toHaveAttribute("target", "_blank");
});
