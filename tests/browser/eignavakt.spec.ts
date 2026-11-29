// End-to-end tests for "Fasteignir til sölu" and Eignavakt. They need a server
// started with EIGNAVAKT_DEV=1 LISTINGS_FIXTURES=1 EIGNAVAKT_DEV_DIR=.eignavakt-test
// and no real listing source (synthetic listings, local store and outbox), and
// skip otherwise. They reset .eignavakt-test/, so they run serially and never
// touch a developer's .eignavakt-dev/ data.
import {
  test,
  expect,
  type Page,
  type APIRequestContext,
} from "@playwright/test";
import {
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";

const DEV = ".eignavakt-test";
const CRON = { Authorization: "Bearer development-cron-secret" };
test.describe.configure({ mode: "serial" });

async function devMode(request: APIRequestContext) {
  const r = await request.get("/api/listings");
  const body = r.ok() ? await r.json() : null;
  if (
    !body?.monitoring ||
    !body.sources.every((s: { fixture: boolean }) => s.fixture)
  )
    return false;
  // The server must keep its state in the test directory.
  rmSync(`${DEV}/store.json`, { force: true });
  await request.post("/api/eignavakt/cron", { headers: CRON });
  return existsSync(`${DEV}/store.json`);
}
async function reset(request: APIRequestContext) {
  for (const f of ["store.json", "outbox.json", "fixture-feed.json"])
    rmSync(`${DEV}/${f}`, { force: true });
  const r = await request.post("/api/eignavakt/cron", { headers: CRON });
  expect(r.ok()).toBeTruthy();
  return r.json();
}
const outbox = (): {
  to: string;
  subject: string;
  text: string;
  headers?: Record<string, string>;
}[] =>
  existsSync(`${DEV}/outbox.json`)
    ? JSON.parse(readFileSync(`${DEV}/outbox.json`, "utf8"))
    : [];
const feed = (overrides: object) => {
  mkdirSync(DEV, { recursive: true });
  writeFileSync(`${DEV}/fixture-feed.json`, JSON.stringify(overrides));
};
async function openMap(page: Page) {
  await page.goto("/til-solu");
  await expect(page.locator(".ls-map-canvas[data-ready='1']")).toBeVisible({
    timeout: 20000,
  });
  await expect(page.locator(".ls-pill").first()).toBeVisible({
    timeout: 15000,
  });
}

test.beforeEach(async ({ page, request }) => {
  test.skip(
    !(await devMode(request)),
    "Needs EIGNAVAKT_DEV=1 LISTINGS_FIXTURES=1 EIGNAVAKT_DEV_DIR=.eignavakt-test and no real source",
  );
  await page.route("https://tile.openstreetmap.org/**", (r) =>
    r.fulfill({
      contentType: "image/png",
      body: readFileSync("tests/fixtures/neutral-tile.png"),
    }),
  );
});

test("draw a circle, save, verify by email, receive exactly one alert, unsubscribe", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const baseline = await reset(request);
  expect(baseline.providers[0]).toMatchObject({
    id: "profun",
    accepted: true,
    baseline: true,
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await openMap(page);
  await expect(page.getByText("Prófunargögn.", { exact: false })).toBeVisible();
  await expect(page.getByRole("tab", { name: /Eignir/ })).toContainText("180");

  // Draw: click "Teikna hring", then drag outward on the map.
  await page.getByRole("button", { name: "Teikna hring" }).first().click();
  await expect(page.locator(".ls-draw-hint")).toContainText(
    "Smelltu og dragðu",
  );
  await page.mouse.move(520, 480);
  await page.mouse.down();
  await page.mouse.move(580, 480, { steps: 4 });
  await page.mouse.move(640, 480, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator(".ls-radius-label")).toHaveText(/km|m/);
  const editor = page.locator(".watch-editor");
  await expect(editor).toContainText("Hringur");
  await editor.getByLabel("Nafn svæðis").fill("Vesturbær");
  // The radius slider is a keyboard alternative to dragging the edge.
  await editor.getByLabel(/Radíus/).focus();
  await page.keyboard.press("ArrowRight");
  await expect(editor.locator(".watch-count")).toContainText("eign");
  await editor.getByRole("button", { name: "Lokið" }).click();
  await expect(page.locator(".watch-item")).toContainText("Vesturbær");

  // Drafts survive a reload.
  await page.reload();
  await expect(page.locator(".ls-map-canvas[data-ready='1']")).toBeVisible({
    timeout: 20000,
  });
  await page.getByRole("tab", { name: /Mín vaktarsvæði/ }).click();
  await expect(page.locator(".watch-item")).toContainText("Vesturbær");

  // Save: email dialog.
  const email = `prof+${Date.now()}@example.is`;
  await page.getByRole("button", { name: "Vista eignavakt" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Fá tilkynningar um nýjar eignir",
  });
  await expect(dialog).toContainText("Vesturbær");
  await dialog.getByLabel("Netfang").fill(email);
  await dialog.getByRole("button", { name: "Fá tilkynningar" }).click();
  await expect(dialog).toContainText("Athugaðu pósthólfið");
  await dialog.getByRole("button", { name: "Loka" }).click();

  // Nothing is monitored before verification.
  const verifyMail = outbox().find(
    (m) => m.to === email && m.subject === "Staðfestu eignavaktina þína",
  );
  expect(verifyMail).toBeTruthy();
  const token = /#t=([\w.-]+)/.exec(verifyMail!.text)![1];
  await page.goto(`/eignavakt/stadfesta#t=${token}`);
  await page.getByRole("button", { name: "Staðfesta og hefja vöktun" }).click();
  await expect(
    page.getByRole("heading", { name: "Eignavaktin er virk" }),
  ).toBeVisible();
  // The token is removed from the address bar.
  expect(page.url()).not.toContain("#t=");
  const link = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("fasteign.eignavakt")!),
  );
  expect(link.email).toBe(email);

  // The verified area, as stored on the server.
  const managed = await (
    await request.post("/api/eignavakt/manage", {
      data: { action: "get", token: link.token },
    })
  ).json();
  const area = managed.view.areas[0];
  expect(area).toMatchObject({ name: "Vesturbær", enabled: true });
  expect(area.activeSince).toBeTruthy();
  const [lng, lat] = area.geometry.center;

  // A new advertisement appears inside the circle; one outside; one with an
  // approximate location inside.
  const listing = (id: string, coordinates: number[], precision = "exact") => ({
    providerId: id,
    url: `https://example.com/profunargogn/${id}`,
    status: "active",
    providerStatus: "Til sölu",
    address: {
      street: "Prófunargata",
      number: "99",
      unit: "íbúð 0201",
      postcode: "107",
      municipality: "Reykjavíkurborg",
    },
    location: { coordinates, precision },
    price: 79_900_000,
    type: "apartment",
    size: 85,
    rooms: 3,
    bedrooms: 2,
    built: 1962,
  });
  feed({
    add: [
      listing("e2e-inside", [lng + 0.001, lat]),
      listing("e2e-outside", [lng + 0.5, lat]),
      listing("e2e-approx", [lng, lat + 0.001], "approximate"),
    ],
  });
  const run = await (
    await request.post("/api/eignavakt/cron", { headers: CRON })
  ).json();
  expect(run.providers[0].events.new).toBe(3);
  expect(run.matched).toBe(1);
  expect(run.emailsSent).toBe(1);
  const alerts = outbox().filter(
    (m) => m.to === email && m.subject.startsWith("Ný eign"),
  );
  expect(alerts).toHaveLength(1);
  expect(alerts[0].subject).toBe(
    "Ný eign á vaktarsvæðinu Vesturbær: Prófunargata 99",
  );
  expect(alerts[0].text).toContain("Ásett verð: 79,9 m.kr.");
  expect(alerts[0].text).toContain(
    "https://example.com/profunargogn/e2e-inside",
  );
  expect(alerts[0].headers?.["List-Unsubscribe-Post"]).toBe(
    "List-Unsubscribe=One-Click",
  );

  // A retry with the same feed sends nothing new.
  const again = await (
    await request.post("/api/eignavakt/cron", { headers: CRON })
  ).json();
  expect(again.matched).toBe(0);
  expect(
    outbox().filter((m) => m.to === email && m.subject.startsWith("Ný eign")),
  ).toHaveLength(1);

  // Mín eignavakt lists the match; the listing opens with its details.
  await page.goto("/eignavakt/stjorna");
  await expect(
    page.getByRole("heading", { name: "Nýjar eignir á svæðunum" }),
  ).toBeVisible();
  await expect(page.locator(".ev-matches")).toContainText("Prófunargata 99");
  await expect(page.locator(".ev-matches")).toContainText("tilkynnt");
  await page.locator(".ev-matches a").first().click();
  await expect(page).toHaveURL(/til-solu\?eign=profun%3Ae2e-inside/);
  const detail = page.locator(".ls-detail");
  await expect(detail).toContainText("ÁSETT VERÐ (AUGLÝSING)");
  await expect(detail).toContainText("79,9 m.kr.");
  await expect(detail).toContainText("Til samanburðar: þinglýstar sölur (HMS)");
  await expect(
    detail.getByRole("link", { name: /Skoða auglýsingu/ }),
  ).toHaveAttribute("href", "https://example.com/profunargogn/e2e-inside");

  // On this device the map now shows the verified watch.
  await page.getByRole("tab", { name: /Mín vaktarsvæði/ }).click();
  await expect(page.locator(".watch-status.synced")).toContainText(email);

  // Unsubscribe deletes everything.
  await page.goto("/eignavakt/stjorna");
  await page.getByRole("button", { name: "Afskrá mig" }).click();
  await page.getByRole("button", { name: "Já, afskrá og eyða öllu" }).click();
  await expect(
    page.getByRole("heading", { name: "Afskráning tókst" }),
  ).toBeVisible();
  const gone = await request.post("/api/eignavakt/manage", {
    data: { action: "get", token: link.token },
  });
  expect(gone.status()).toBe(404);
});

test("polygon drawing, filters and map/list synchronization", async ({
  page,
  request,
}) => {
  await reset(request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openMap(page);
  const count = page.locator(".ls-count strong");
  const before = Number(await count.innerText());
  await page.getByLabel("Tegund").selectOption("apartment");
  await expect
    .poll(async () => Number(await count.innerText()))
    .toBeLessThan(before);
  await page.getByRole("button", { name: "Hreinsa síur" }).first().click();
  await expect.poll(async () => Number(await count.innerText())).toBe(before);

  // Selecting a listing in the list highlights its pill and opens the preview.
  const first = page.locator(".ls-card").first();
  const key = await first.getAttribute("data-key");
  await first.locator(".ls-card-main").click();
  await expect(page.locator(".ls-preview")).toBeVisible();
  await expect(page.locator(`.ls-pill.active`)).toHaveCount(1);
  await expect(page.locator(`.ls-card[data-key="${key}"]`)).toHaveClass(
    /active/,
  );
  await page.getByRole("button", { name: "Loka", exact: true }).click();

  // Polygon: four clicks, then click the first vertex to close.
  await page.getByRole("button", { name: "Teikna svæði" }).first().click();
  const pts: [number, number][] = [
    [300, 380],
    [520, 360],
    [560, 600],
    [320, 620],
  ];
  for (const [x, y] of pts) await page.mouse.click(x, y);
  await expect(page.locator(".ls-draw-hint")).toContainText("4 punktar");
  await page.mouse.click(pts[0][0], pts[0][1]);
  await expect(page.locator(".watch-editor")).toContainText("4 hornpunktar");

  // Escape cancels a drawing in progress without creating an area.
  await page.getByRole("button", { name: "Lokið" }).click();
  await page.getByRole("button", { name: "Teikna svæði" }).first().click();
  await page.mouse.click(700, 400);
  await page.keyboard.press("Escape");
  await expect(page.locator(".ls-draw-hint")).toBeHidden();
  await expect(page.locator(".watch-item")).toHaveCount(1);

  // A self-intersecting outline is rejected with an explanation.
  await page.getByRole("button", { name: "Teikna svæði" }).first().click();
  for (const [x, y] of [
    [300, 380],
    [560, 600],
    [560, 380],
    [300, 600],
  ] as [number, number][])
    await page.mouse.click(x, y);
  await page.getByRole("button", { name: "Ljúka svæði" }).click();
  await expect(page.locator(".ls-toast")).toContainText("skerast");
});

test("keyboard: a circle can be created and resized without a pointer", async ({
  page,
  request,
}) => {
  await reset(request);
  await page.setViewportSize({ width: 1280, height: 860 });
  await openMap(page);
  await page.getByRole("tab", { name: /Mín vaktarsvæði/ }).click();
  await page
    .locator(".watch-draw-buttons")
    .getByRole("button", { name: "Teikna hring" })
    .focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Hringur um miðju kortsins" }).focus();
  await page.keyboard.press("Enter");
  const slider = page.getByLabel(/Radíus/);
  await expect(slider).toBeVisible();
  const label = await slider.getAttribute("aria-valuetext");
  await slider.focus();
  await page.keyboard.press("End");
  await expect(slider).toHaveAttribute("aria-valuetext", "10 km");
  expect(label).not.toBe("10 km");
});

test("mobile: map first, tap places a circle, bottom sheet, no sideways scroll", async ({
  page,
  request,
}) => {
  await reset(request);
  await page.setViewportSize({ width: 390, height: 844 });
  await openMap(page);
  const sheet = page.locator(".ls-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.locator(".ls-sheet-handle")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await page.getByRole("button", { name: "Teikna hring" }).first().click();
  // A single tap (no drag) places a circle sized to the view.
  await page.mouse.click(195, 420);
  await expect(sheet.locator(".ls-sheet-handle")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(page.locator(".watch-editor")).toContainText("Hringur");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Síur", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Síur" })).toBeVisible();
  await page.getByRole("button", { name: "Loka síum" }).click();
});

test("failed and empty syncs keep listings; the cron endpoint requires its secret", async ({
  request,
}) => {
  await reset(request);
  expect((await request.post("/api/eignavakt/cron")).status()).toBe(401);
  feed({ fail: true });
  const failed = await (
    await request.post("/api/eignavakt/cron", { headers: CRON })
  ).json();
  expect(failed.providers[0]).toMatchObject({ accepted: false });
  feed({ empty: true });
  const empty = await (
    await request.post("/api/eignavakt/cron", { headers: CRON })
  ).json();
  expect(empty.providers[0].accepted).toBe(false);
  const listings = await (await request.get("/api/listings")).json();
  expect(listings.listings.length).toBe(180);
  expect(listings.sources[0].failing).toBe(true);
  rmSync(`${DEV}/fixture-feed.json`, { force: true });
});

test.describe("touch", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  test("a circle's edge can be dragged by touch without panning the map", async ({
    page,
    request,
  }) => {
    await reset(request);
    await openMap(page);
    await page.getByRole("button", { name: "Teikna hring" }).first().click();
    await page.touchscreen.tap(195, 420);
    await expect(page.locator(".watch-editor")).toBeVisible();
    // Collapse the sheet to uncover the map.
    await page.locator(".ls-sheet-handle").click();
    const label = page.locator(".ls-radius-label");
    const before = await label.textContent();
    const box = (await label.boundingBox())!;
    // The readout floats 26 px above the edge handle.
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2 + 26;
    const pill = page.locator(".ls-pill").first(),
      key = await pill.getAttribute("data-key"),
      fixed = page.locator(`.ls-pill[data-key="${key}"]`),
      p0 = (await fixed.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    for (let i = 1; i <= 8; i++)
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: x + i * 8, y }],
      });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await expect(label).not.toHaveText(before!);
    const p1 = (await fixed.boundingBox())!;
    expect(Math.abs(p1.x - p0.x) + Math.abs(p1.y - p0.y)).toBeLessThan(1);
  });
});
