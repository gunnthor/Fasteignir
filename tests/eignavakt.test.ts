import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryStore, type Store } from "../lib/eignavakt-store";
import { memoryMailer, type Mailer, type OutboxEntry } from "../lib/mailer";
import {
  K,
  getManaged,
  requestManageLink,
  requestSubscription,
  unsubscribe,
  updateManaged,
  verifySubscription,
  type Ctx,
  type Match,
} from "../lib/eignavakt";
import { runCycle } from "../lib/listing-cycle";
import { loadSnapshot } from "../lib/listing-store";
import { destination, type LngLat } from "../lib/geo";
import type {
  FetchResult,
  ListingProvider,
  ProviderListing,
} from "../lib/listing-types";
import { INFO, listing } from "./fixtures/listings";

const CENTER: LngLat = [-21.9566, 64.1453];
const IP = "203.0.113.7";

function setup(start = Date.UTC(2026, 9, 18, 9)) {
  let clock = start;
  const store = memoryStore(() => clock),
    mailer = memoryMailer(),
    ctx: Ctx = {
      store,
      mailer,
      secret: "test-secret-test-secret-test-secret!",
      siteUrl: "https://fasteign.test",
      now: () => new Date(clock),
    };
  let feed: FetchResult = {
    ok: true,
    listings: [],
    rejected: 0,
    fetchedAt: "",
  };
  const provider: ListingProvider = {
    info: INFO,
    configured: () => true,
    fetch: async () => feed,
  };
  return {
    ctx,
    store,
    mailer,
    provider,
    advance: (hours: number) => (clock += hours * 3_600_000),
    setFeed: (listings: ProviderListing[]) =>
      (feed = {
        ok: true,
        listings,
        rejected: 0,
        fetchedAt: new Date(clock).toISOString(),
      }),
    failFeed: () =>
      (feed = { ok: false, error: "tenging rofnaði", fetchedAt: "" }),
    cycle: (providers: ListingProvider[] = [provider]) =>
      runCycle({ store, providers, alerts: ctx }, new Date(clock)),
  };
}

const vesturbaer = (extra: object = {}) => ({
  id: "vesturbaer",
  name: "Vesturbær",
  color: "#2e715c",
  enabled: true,
  geometry: { kind: "circle", center: CENTER, radius: 1500 },
  filters: {
    types: ["apartment"],
    minSize: 70,
    maxSize: 110,
    maxPrice: 90_000_000,
  },
  ...extra,
});
const at = (meters: number, bearing = 90) => ({
  coordinates: destination(CENTER, bearing, meters),
  precision: "exact" as const,
});
const tokenFrom = (mail: OutboxEntry) =>
  /#t=([\w.-]+)/.exec(mail.text)?.[1] ?? "";

async function subscribe(
  env: ReturnType<typeof setup>,
  email: string,
  areas = [vesturbaer()],
  mode = "instant",
) {
  const r = await requestSubscription(env.ctx, { email, areas, mode, ip: IP });
  assert.ok(r.ok, JSON.stringify(r));
  const mail = env.mailer.outbox.at(-1)!;
  assert.equal(mail.to, email.toLowerCase());
  assert.equal(mail.subject, "Staðfestu eignavaktina þína");
  return tokenFrom(mail);
}
async function verified(
  env: ReturnType<typeof setup>,
  email: string,
  areas?: object[],
  mode?: string,
) {
  const v = await verifySubscription(
    env.ctx,
    await subscribe(env, email, areas as never, mode),
  );
  assert.ok(v.ok, JSON.stringify(v));
  return v.ok ? v.manageToken : "";
}
const alerts = (m: { outbox: OutboxEntry[] }, to?: string) =>
  m.outbox.filter(
    (e) => e.idempotencyKey.startsWith("alert-") && (!to || e.to === to),
  );

test("full flow: draw, save, verify, then exactly one alert for a new matching listing", async () => {
  const env = setup();
  env.setFeed([
    listing("L1", { location: at(200) }),
    listing("L2", { location: at(5000) }),
  ]);
  await env.cycle(); // baseline
  const manage = await verified(env, "Notandi@Example.is");
  const welcome = env.mailer.outbox.at(-1)!;
  assert.equal(welcome.subject, "Eignavaktin þín er virk");
  assert.match(
    welcome.headers!["List-Unsubscribe"],
    /^<https:\/\/fasteign\.test\/api\/eignavakt\/unsubscribe\?t=s/,
  );

  // L1 was already on the market inside the area: no alert.
  env.advance(2);
  env.setFeed([
    listing("L1", { location: at(200) }),
    listing("L2", { location: at(5000) }),
    listing("L3", {
      location: at(900),
      address: {
        street: "Hagamelur",
        number: "12",
        unit: null,
        postcode: "107",
        municipality: "Reykjavíkurborg",
      },
    }),
  ]);
  const report = await env.cycle();
  assert.equal(report.matched, 1);
  assert.equal(report.emailsSent, 1);
  const [mail] = alerts(env.mailer);
  assert.equal(mail.subject, "Ný eign á vaktarsvæðinu Vesturbær: Hagamelur 12");
  assert.match(mail.text, /Ásett verð: 79,9 m\.kr\./);
  assert.match(mail.text, /Stærð: 85 m²/);
  assert.match(mail.text, /Heimild: Prófveita/);
  assert.match(mail.text, /Skoða auglýsingu: https:\/\/example\.com\/eign\/L3/);
  assert.match(mail.text, /til-solu\?eign=test%3AL3/);
  assert.match(mail.text, /hringur, 1,5 km/);

  // Repeated runs with the same feed send nothing more.
  env.advance(2);
  await env.cycle();
  env.advance(2);
  await env.cycle();
  assert.equal(alerts(env.mailer).length, 1);

  const view = await getManaged(env.ctx, manage, IP);
  assert.ok(view.ok);
  if (view.ok) {
    assert.equal(view.view.matches.length, 1);
    assert.ok(view.view.matches[0].notifiedAt);
    assert.equal(view.view.deliveries[0].status, "sent");
  }
});

test("non-matching listings are ignored: outside, filtered out, no or approximate coordinates, unknown status", async () => {
  const env = setup();
  env.setFeed([listing("L0", { location: at(100) })]);
  await env.cycle();
  await verified(env, "a@example.is");
  env.advance(1);
  env.setFeed([
    listing("L0", { location: at(100) }),
    listing("OUT", { location: at(1501) }),
    listing("EDGE", { location: at(1500, 180) }),
    listing("BIG", { location: at(300), size: 140 }),
    listing("HOUSE", { location: at(300), type: "house" }),
    listing("NOSIZE", { location: at(300), size: null }),
    listing("NOLOC", { location: null }),
    listing("APPROX", { location: { ...at(300), precision: "approximate" } }),
    listing("UNKNOWN", { location: at(300), status: "unknown" }),
    listing("RESERVED", { location: at(300), status: "reserved" }),
  ]);
  const report = await env.cycle();
  assert.equal(report.matched, 1);
  const [mail] = alerts(env.mailer);
  assert.match(mail.text, /eign\/EDGE/);
});

test("an unverified subscriber gets no alerts; an expired verification link fails", async () => {
  const env = setup();
  env.setFeed([listing("L0", { location: at(100) })]);
  await env.cycle();
  const token = await subscribe(env, "b@example.is");
  env.advance(1);
  env.setFeed([
    listing("L0", { location: at(100) }),
    listing("L1", { location: at(200) }),
  ]);
  await env.cycle();
  assert.equal(alerts(env.mailer).length, 0);
  env.advance(48);
  const expired = await verifySubscription(env.ctx, token);
  assert.equal(expired.ok, false);
  assert.equal((expired as { status: number }).status, 410);
  // A verification link works once.
  const again = await subscribe(env, "b@example.is");
  assert.ok((await verifySubscription(env.ctx, again)).ok);
  assert.equal((await verifySubscription(env.ctx, again)).ok, false);
});

test("several subscribers match one property; one subscriber with overlapping areas gets one email", async () => {
  const env = setup();
  env.setFeed([listing("L0", { location: at(100) })]);
  await env.cycle();
  await verified(env, "one@example.is");
  await verified(env, "two@example.is", [
    vesturbaer(),
    vesturbaer({
      id: "midbaer",
      name: "Miðbær",
      geometry: {
        kind: "polygon",
        ring: [
          destination(CENTER, 0, 2000),
          destination(CENTER, 120, 2000),
          destination(CENTER, 240, 2000),
        ],
      },
      filters: {},
    }),
  ]);
  env.advance(1);
  env.setFeed([
    listing("L0", { location: at(100) }),
    listing("L7", { location: at(400) }),
  ]);
  const report = await env.cycle();
  assert.equal(report.matched, 2);
  assert.equal(alerts(env.mailer, "one@example.is").length, 1);
  const two = alerts(env.mailer, "two@example.is");
  assert.equal(two.length, 1);
  assert.match(
    two[0].text,
    /Vaktarsvæði: Vesturbær \(hringur, 1,5 km\), Miðbær/,
  );
  assert.equal((two[0].text.match(/Skoða auglýsingu/g) ?? []).length, 1);
});

test("the same property advertised by two providers alerts once", async () => {
  const env = setup();
  let otherFeed: FetchResult = {
    ok: true,
    listings: [],
    rejected: 0,
    fetchedAt: "",
  };
  const other: ListingProvider = {
    info: { ...INFO, id: "other", name: "Önnur veita" },
    configured: () => true,
    fetch: async () => otherFeed,
  };
  env.setFeed([listing("L0", { location: at(100) })]);
  otherFeed = {
    ...otherFeed,
    listings: [listing("Z0", { location: at(3000) })],
  };
  await env.cycle([env.provider, other]);
  await verified(env, "c@example.is");
  env.advance(1);
  env.setFeed([
    listing("L0", { location: at(100) }),
    listing("L9", { location: at(300), fastnum: "2009999" }),
  ]);
  otherFeed = {
    ...otherFeed,
    listings: [
      listing("Z0", { location: at(3000) }),
      listing("Z9", { location: at(301), fastnum: "2009999" }),
    ],
  };
  const report = await env.cycle([env.provider, other]);
  assert.equal(report.matched, 1);
  assert.equal(alerts(env.mailer).length, 1);
  // And again when the second provider only lists it a day later.
  env.advance(24);
  otherFeed = {
    ...otherFeed,
    listings: [
      ...otherFeed.listings,
      listing("Z10", { location: at(500), fastnum: "2009999" }),
    ],
  };
  await env.cycle([env.provider, other]);
  assert.equal(alerts(env.mailer).length, 1);
});

test("a failed sync sends nothing and marks nothing withdrawn; recovery alerts on new listings", async () => {
  const env = setup();
  const base = Array.from({ length: 25 }, (_, i) =>
    listing(`B${i}`, { location: at(3000 + i * 10) }),
  );
  env.setFeed(base);
  await env.cycle();
  await verified(env, "d@example.is");
  env.advance(1);
  env.failFeed();
  const failed = await env.cycle();
  assert.equal(failed.providers[0].accepted, false);
  env.advance(1);
  env.setFeed([]);
  const empty = await env.cycle();
  assert.equal(empty.providers[0].accepted, false);
  const snap = await loadSnapshot(env.store);
  assert.ok(snap!.listings.every((l) => l.status === "active"));
  assert.equal(snap!.providers[0].failures, 2);
  env.advance(1);
  env.setFeed([...base, listing("NEW", { location: at(250) })]);
  const back = await env.cycle();
  assert.ok(back.providers[0].accepted);
  assert.equal(alerts(env.mailer).length, 1);
});

test("retries never duplicate: failed send, then crash after sending", async () => {
  const env = setup();
  env.setFeed([listing("L0", { location: at(100) })]);
  await env.cycle();
  await verified(env, "e@example.is");
  env.advance(1);
  env.setFeed([
    listing("L0", { location: at(100) }),
    listing("L1", { location: at(200) }),
  ]);
  env.mailer.failNext = 1;
  const first = await env.cycle();
  assert.equal(first.emailsFailed, 1);
  assert.equal(alerts(env.mailer).length, 0);
  env.advance(1);
  const second = await env.cycle();
  assert.equal(second.emailsSent, 1);
  assert.equal(alerts(env.mailer).length, 1);

  // Crash between the provider accepting the mail and the run recording it:
  // the mailer delivers, then the process dies before matches are saved.
  env.advance(1);
  env.setFeed([
    listing("L0", { location: at(100) }),
    listing("L1", { location: at(200) }),
    listing("L2", { location: at(300) }),
  ]);
  const crashing: Mailer = {
    kind: "memory",
    async send(mail) {
      await env.mailer.send(mail);
      throw Error("process killed");
    },
  };
  await assert.rejects(
    runCycle(
      {
        store: env.store,
        providers: [env.provider],
        alerts: { ...env.ctx, mailer: crashing },
      },
      env.ctx.now(),
    ),
  );
  assert.equal(alerts(env.mailer).length, 2);
  env.advance(1);
  await env.cycle();
  const sent = alerts(env.mailer);
  assert.equal(sent.length, 2, "the resend reused the idempotency key");
  const view = (await env.store.get<Match[]>(
    K.matches((await env.store.smembers(K.subs))[0]),
  ))!;
  assert.ok(view.every((m) => m.notifiedAt));
});

test("daily digest collects matches and sends once after 07:00", async () => {
  const env = setup(Date.UTC(2026, 9, 18, 1));
  env.setFeed([listing("L0", { location: at(100) })]);
  await env.cycle();
  await verified(env, "f@example.is", undefined, "daily");
  env.advance(1);
  env.setFeed([
    listing("L0", { location: at(100) }),
    listing("L1", { location: at(200) }),
  ]);
  await env.cycle();
  env.advance(2);
  env.setFeed([
    listing("L0", { location: at(100) }),
    listing("L1", { location: at(200) }),
    listing("L2", { location: at(300) }),
  ]);
  await env.cycle();
  assert.equal(alerts(env.mailer).length, 0);
  env.advance(4); // 08:00
  await env.cycle();
  const [digest] = alerts(env.mailer);
  assert.equal(digest.subject, "2 nýjar eignir á vaktarsvæðum þínum");
  assert.match(digest.text, /^Daglegt yfirlit eignavaktar/);
  env.advance(2);
  env.setFeed([
    listing("L0", { location: at(100) }),
    listing("L1", { location: at(200) }),
    listing("L2", { location: at(300) }),
    listing("L3", { location: at(400) }),
  ]);
  await env.cycle();
  assert.equal(alerts(env.mailer).length, 1, "next digest waits ~20 hours");
});

test("listings withdrawn before a digest are dropped from it", async () => {
  const env = setup(Date.UTC(2026, 9, 18, 1));
  env.setFeed([listing("L0", { location: at(100) })]);
  await env.cycle();
  await verified(env, "g@example.is", undefined, "daily");
  env.advance(1);
  env.setFeed([
    listing("L0", { location: at(100) }),
    listing("L1", { location: at(200) }),
  ]);
  await env.cycle();
  env.advance(6);
  env.setFeed([listing("L0", { location: at(100) })]);
  await env.cycle();
  assert.equal(alerts(env.mailer).length, 0);
});

test("unsubscribe erases the subscriber; old links stop working", async () => {
  const env = setup();
  env.setFeed([listing("L0", { location: at(100) })]);
  await env.cycle();
  const manage = await verified(env, "h@example.is");
  const unsubLink = /Afskrá|unsubscribe\?t=([\w.-]+)/.exec(
    env.mailer.outbox.at(-1)!.headers!["List-Unsubscribe"],
  )!;
  const token = /t=([\w.-]+)>/.exec(
    env.mailer.outbox.at(-1)!.headers!["List-Unsubscribe"],
  )![1];
  assert.ok(unsubLink);
  assert.ok((await unsubscribe(env.ctx, token)).ok);
  assert.ok(
    (await unsubscribe(env.ctx, token)).ok,
    "repeated one-click POST is harmless",
  );
  assert.equal((await getManaged(env.ctx, manage, IP)).ok, false);
  assert.deepEqual(await env.store.smembers(K.subs), []);
  env.advance(1);
  env.setFeed([
    listing("L0", { location: at(100) }),
    listing("L1", { location: at(200) }),
  ]);
  await env.cycle();
  assert.equal(alerts(env.mailer).length, 0);
});

test("editing an area restarts its monitoring; renaming and pausing behave", async () => {
  const env = setup();
  env.setFeed([listing("L0", { location: at(100) })]);
  await env.cycle();
  const manage = await verified(env, "i@example.is");
  const before = await getManaged(env.ctx, manage, IP);
  assert.ok(before.ok);
  if (!before.ok) return;
  const original = before.view.areas[0];
  env.advance(1);
  const renamed = await updateManaged(
    env.ctx,
    manage,
    {
      areas: [
        {
          ...original,
          name: "Vesturbærinn",
          activeSince: "2020-01-01T00:00:00.000Z",
        },
      ],
    },
    IP,
  );
  assert.ok(renamed.ok);
  if (!renamed.ok) return;
  assert.equal(
    renamed.view.areas[0].activeSince,
    original.activeSince,
    "client cannot backdate monitoring",
  );
  const moved = await updateManaged(
    env.ctx,
    manage,
    {
      areas: [
        {
          ...original,
          geometry: { kind: "circle", center: CENTER, radius: 2000 },
        },
      ],
    },
    IP,
  );
  assert.ok(
    moved.ok && moved.view.areas[0].activeSince === env.ctx.now().toISOString(),
  );
  const paused = await updateManaged(
    env.ctx,
    manage,
    { areas: [{ ...original, enabled: false }], mode: "daily" },
    IP,
  );
  assert.ok(
    paused.ok &&
      paused.view.areas[0].activeSince === null &&
      paused.view.mode === "daily",
  );
  env.advance(1);
  env.setFeed([
    listing("L0", { location: at(100) }),
    listing("L1", { location: at(200) }),
  ]);
  await env.cycle();
  assert.equal(alerts(env.mailer).length, 0, "paused areas do not alert");
  const bad = await updateManaged(
    env.ctx,
    manage,
    {
      areas: [
        {
          ...original,
          geometry: { kind: "circle", center: [10, 50], radius: 900 },
        },
      ],
    },
    IP,
  );
  assert.equal(bad.ok, false);
});

test("subscription input validation, rate limits and no address enumeration", async () => {
  const env = setup();
  const bad = await requestSubscription(env.ctx, {
    email: "not-an-email",
    areas: [vesturbaer()],
    mode: "instant",
    ip: IP,
  });
  assert.equal(bad.ok, false);
  const none = await requestSubscription(env.ctx, {
    email: "j@example.is",
    areas: [],
    mode: "instant",
    ip: IP,
  });
  assert.equal(none.ok, false);
  const huge = await requestSubscription(env.ctx, {
    email: "j@example.is",
    areas: Array.from({ length: 11 }, (_, i) => vesturbaer({ id: `a${i}` })),
    mode: "instant",
    ip: IP,
  });
  assert.equal(huge.ok, false);
  for (let i = 0; i < 3; i++)
    assert.ok(
      (
        await requestSubscription(env.ctx, {
          email: "j@example.is",
          areas: [vesturbaer()],
          mode: "instant",
          ip: `10.0.0.${i}`,
        })
      ).ok,
    );
  const limited = await requestSubscription(env.ctx, {
    email: "j@example.is",
    areas: [vesturbaer()],
    mode: "instant",
    ip: "10.0.0.9",
  });
  assert.equal((limited as { status: number }).status, 429);
  const before = env.mailer.outbox.length;
  assert.ok(
    (await requestManageLink(env.ctx, { email: "nobody@example.is", ip: IP }))
      .ok,
  );
  assert.equal(
    env.mailer.outbox.length,
    before,
    "unknown address: same answer, no mail",
  );
  // Stored data never contains a plain verification token.
  assert.equal(JSON.stringify(await env.store.get(K.subs)), "null");
});

test("a new management link revokes the previous one", async () => {
  const env = setup();
  const manage = await verified(env, "k@example.is");
  assert.ok(
    (await requestManageLink(env.ctx, { email: "K@example.is", ip: IP })).ok,
  );
  const fresh = tokenFrom(env.mailer.outbox.at(-1)!);
  assert.notEqual(fresh, manage);
  assert.equal((await getManaged(env.ctx, manage, IP)).ok, false);
  assert.ok((await getManaged(env.ctx, fresh, IP)).ok);
  assert.equal(
    (await getManaged(env.ctx, `${fresh.split(".")[0]}.forged`, IP)).ok,
    false,
  );
});

test("concurrent cycles are prevented by the lock; listings sync without email configured", async () => {
  const env = setup();
  env.setFeed([listing("L0")]);
  await env.store.set(K.lock, "other", { nx: true, ttl: 60 });
  assert.match((await env.cycle()).skipped!, /í gangi/);
  await env.store.del(K.lock);
  const store: Store = memoryStore();
  const report = await runCycle({
    store,
    providers: [env.provider],
    alerts: null,
  });
  assert.equal(report.monitoring, false);
  assert.equal((await loadSnapshot(store))!.listings.length, 1);
  // Removing a provider from configuration removes its listings.
  await runCycle({ store, providers: [], alerts: null });
  assert.equal((await loadSnapshot(store))!.listings.length, 0);
});
