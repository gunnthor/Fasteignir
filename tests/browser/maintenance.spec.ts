import { expect, test, type Page } from "@playwright/test";

async function widthFits(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    )
    .toBe(true);
}

test("maintenance compares privately entered alternatives, project cash and unit payments", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/vidhald?fastnum=2288769");
  await expect(page.getByRole("link", { name: /F2288769/ })).toHaveAttribute(
    "href",
    "/eign/2288769",
  );
  await expect(page.getByText("Byrjaðu á einu verki")).toBeVisible();
  await page.getByLabel("Fjöldi íbúða").fill("7");
  await page.getByLabel("Byggingarhluti").selectOption("Múrhúð");
  await page
    .getByLabel("Einingarverð (kr.)", { exact: true })
    .fill("5.600.000");
  await page.getByLabel("Greiðslutími í mánuðum").fill("8");
  const payments = page.getByRole("table", { name: "Kostnaður eftir íbúð" });
  await expect(payments.locator("tbody tr")).toHaveCount(8);
  await expect(
    payments.locator("tbody tr").first().locator("td").last(),
  ).toHaveText("100.000 kr.");
  await page
    .getByText("Greiðsluáætlun eftir mánuðum", { exact: false })
    .click();
  await expect(
    page.getByRole("table", { name: "Greiðsluáætlun" }).locator("tbody tr"),
  ).toHaveCount(8);
  await page.getByLabel("Endurtekið á hve margra ára fresti?").fill("5");
  await page.getByRole("button", { name: "Afrita í leið B" }).click();
  await page
    .getByLabel("Einingarverð (kr.)", { exact: true })
    .fill("8.400.000");
  await page.getByLabel("Endurtekið á hve margra ára fresti?").fill("10");
  const comparison = page.getByRole("table", { name: "Samanburður leiða" });
  await expect(
    comparison.getByRole("row", { name: /Næstu 20 ár/ }).locator("td"),
  ).toHaveText(["22.400.000 kr.", "16.800.000 kr."]);
  await page.getByRole("button", { name: "Leið A", exact: true }).click();
  await expect(
    page.getByLabel("Einingarverð (kr.)", { exact: true }),
  ).toHaveValue("5.600.000");
  await page.getByRole("button", { name: "Uppsafnað" }).click();
  await widthFits(page);
  await page.reload();
  await expect(
    page.getByLabel("Einingarverð (kr.)", { exact: true }),
  ).toHaveValue("");
  await expect(comparison).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("maintenance on mobile checks share totals, handles missing years and isolates private expenses", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/vidhald");
  await page.getByLabel("Fjöldi íbúða").fill("2");
  await page.getByLabel("Viðhaldssjóður (kr.)").fill("10000");
  await page.getByLabel("Byggingarhluti").selectOption("Þakpappi");
  await page.getByLabel("Einingarverð (kr.)", { exact: true }).fill("12000");
  await page.getByLabel("Skipting kostnaðar").selectOption("owned");
  await page.getByLabel("Íbúð 1 (%)").fill("55,5");
  await page.getByLabel("Íbúð 2 (%)").fill("55");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("samtals 100%");
  await page.getByLabel("Íbúð 2 (%)").fill("44,5");
  await expect(
    page.getByRole("table", { name: "Kostnaður eftir íbúð" }),
  ).toContainText("1.110 kr.");
  await page.getByRole("button", { name: "Bæta við verki" }).click();
  await page.getByLabel("Byggingarhluti").selectOption("Eldhús");
  await page.getByLabel("Skipting kostnaðar").selectOption("individual");
  await page.getByLabel("Númer íbúðar").fill("2");
  await page.getByLabel("Einingarverð (kr.)", { exact: true }).fill("7000");
  await page.getByText("Ástand, ending og skoðun").click();
  await page
    .getByLabel("Tímasetja fyrsta verk eftir dæmigerðri endingu")
    .check();
  await expect(page.getByText(/Verk með óþekkt verð/)).toBeVisible();
  await page.getByLabel("Uppsetningarár").fill("1966");
  await page.getByLabel("Dæmigerð ending (ár)").fill("10");
  await expect(
    page.getByRole("table", { name: "Kostnaður eftir íbúð" }),
  ).toContainText("7.890 kr.");
  await widthFits(page);
});
