import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applySync,
  canonicalKey,
  emptySnapshot,
  freshness,
  WITHDRAWN_AFTER_RUNS,
} from "../lib/listing-reconcile";
import { validateListing } from "../lib/listing-validate";
import { buildListingsResponse } from "../lib/listing-api";
import { fixtureListings, FIXTURE_COUNT } from "../lib/listing-fixtures";
import { mapFasteignirProperty } from "../lib/listing-providers";
import {
  matchesFilters,
  normalizeWatchFilters,
  EMPTY_FILTERS,
} from "../lib/listing-filter";
import type {
  FetchResult,
  ListingSnapshot,
  ProviderListing,
} from "../lib/listing-types";
import { INFO, listing } from "./fixtures/listings";

const ok = (listings: ProviderListing[], at: string): FetchResult => ({
  ok: true,
  listings,
  rejected: 0,
  fetchedAt: at,
});
const T = (h: number) =>
  new Date(Date.UTC(2026, 9, 18, 0) + h * 3_600_000).toISOString();
const many = (n: number, from = 1) =>
  Array.from({ length: n }, (_, i) => listing(`L${i + from}`));

function sync(
  prev: ListingSnapshot,
  list: ProviderListing[] | FetchResult,
  h: number,
) {
  return applySync(
    prev,
    INFO,
    Array.isArray(list) ? ok(list, T(h)) : list,
    T(h),
  );
}

test("first sync is a baseline; later new listings produce 'new' events", () => {
  const a = sync(emptySnapshot(T(0)), many(5), 0);
  assert.ok(a.accepted && a.baseline);
  assert.equal(a.events.length, 0);
  assert.equal(a.snapshot.listings.length, 5);
  const b = sync(a.snapshot, many(6), 2);
  assert.equal(b.baseline, false);
  assert.deepEqual(
    b.events.map((e) => [e.kind, e.key]),
    [["new", "test:L6"]],
  );
  assert.equal(
    b.snapshot.listings.find((l) => l.key === "test:L6")?.firstSeen,
    T(2),
  );
  assert.equal(
    b.snapshot.listings.find((l) => l.key === "test:L1")?.firstSeen,
    T(0),
  );
});

test("repeated ingestion of the same feed is a no-op apart from timestamps", () => {
  const a = sync(emptySnapshot(T(0)), many(5), 0);
  const b = sync(a.snapshot, many(5), 1);
  const c = sync(b.snapshot, many(5), 2);
  assert.equal(b.events.length + c.events.length, 0);
  assert.deepEqual(
    c.snapshot.listings.map((l) => [
      l.key,
      l.firstSeen,
      l.lastSeen,
      l.priceHistory.length,
    ]),
    many(5).map((l) => [`test:${l.providerId}`, T(0), T(2), 1]),
  );
});

test("failed sync, zero results and mass drops leave the state untouched", () => {
  const base = sync(emptySnapshot(T(0)), many(30), 0).snapshot;
  const failed = sync(
    base,
    { ok: false, error: "timeout", fetchedAt: T(1) },
    1,
  );
  assert.equal(failed.accepted, false);
  assert.deepEqual(failed.snapshot.listings, base.listings);
  const status = failed.snapshot.providers[0];
  assert.equal(status.failures, 1);
  assert.equal(status.lastSuccess, T(0));
  assert.match(status.lastError!, /timeout/);
  const empty = sync(failed.snapshot, [], 2);
  assert.equal(empty.accepted, false);
  assert.equal(empty.snapshot.providers[0].failures, 2);
  assert.ok(empty.snapshot.listings.every((l) => l.status === "active"));
  const drop = sync(empty.snapshot, many(10), 3);
  assert.equal(drop.accepted, false);
  assert.match(drop.error!, /féll úr 30 í 10/);
  // Recovery: a normal feed is accepted and resets the failure counter.
  const back = sync(drop.snapshot, many(31), 4);
  assert.ok(back.accepted);
  assert.equal(back.snapshot.providers[0].failures, 0);
  assert.deepEqual(
    back.events.map((e) => e.kind),
    ["new"],
  );
});

test("a feed with too many invalid records is rejected", () => {
  const base = sync(emptySnapshot(T(0)), many(5), 0).snapshot;
  const bad = sync(
    base,
    { ok: true, listings: many(5), rejected: 5, fetchedAt: T(1) },
    1,
  );
  assert.equal(bad.accepted, false);
  assert.match(bad.error!, /ógildar/);
});

test("removed listings become unavailable, then withdrawn — never sold", () => {
  let snap = sync(emptySnapshot(T(0)), many(5), 0).snapshot;
  const gone = (h: number) => {
    const out = sync(snap, many(4), h);
    snap = out.snapshot;
    return out;
  };
  const first = gone(1);
  assert.deepEqual(
    first.events.map((e) => [e.kind, e.key]),
    [["unavailable", "test:L5"]],
  );
  assert.equal(
    snap.listings.find((l) => l.key === "test:L5")?.status,
    "unavailable",
  );
  // Enough runs but within 48 hours: still only unavailable.
  for (let i = 2; i <= WITHDRAWN_AFTER_RUNS + 1; i++) gone(i);
  assert.equal(
    snap.listings.find((l) => l.key === "test:L5")?.status,
    "unavailable",
  );
  const late = gone(60);
  assert.deepEqual(
    late.events.map((e) => e.kind),
    ["withdrawn"],
  );
  const l5 = snap.listings.find((l) => l.key === "test:L5")!;
  assert.equal(l5.status, "withdrawn");
  assert.equal(l5.lastSeen, T(0));
  // It comes back: same identity, original firstSeen, a 'reappeared' event.
  const back = sync(snap, many(5), 61);
  assert.deepEqual(
    back.events.map((e) => e.kind),
    ["reappeared"],
  );
  assert.equal(
    back.snapshot.listings.find((l) => l.key === "test:L5")?.firstSeen,
    T(0),
  );
  // Only the provider can declare a sale.
  const sold = sync(
    back.snapshot,
    [...many(4), listing("L5", { status: "sold", providerStatus: "Seld" })],
    62,
  );
  assert.equal(
    sold.snapshot.listings.find((l) => l.key === "test:L5")?.status,
    "sold",
  );
  assert.deepEqual(
    sold.events.map((e) => e.kind),
    ["status"],
  );
});

test("asking-price changes are recorded with history and a price event", () => {
  const a = sync(emptySnapshot(T(0)), [listing("L1")], 0);
  const b = sync(a.snapshot, [listing("L1", { price: 75_500_000 })], 1);
  assert.deepEqual(
    b.events.map((e) => e.kind),
    ["price"],
  );
  const l = b.snapshot.listings[0];
  assert.equal(l.price, 75_500_000);
  assert.deepEqual(l.priceHistory, [
    { at: T(0), price: 79_900_000 },
    { at: T(1), price: 75_500_000 },
  ]);
});

test("unknown status and missing coordinates are kept as unknown, not guessed", () => {
  const v = validateListing({
    ...listing("X1"),
    status: "weird",
    location: { coordinates: [12.5, 55.6], precision: "exact" },
    size: "0",
    rooms: null,
  });
  assert.ok(v.ok);
  if (!v.ok) return;
  assert.equal(v.listing.status, "unknown");
  assert.equal(v.listing.location, null);
  assert.equal(v.listing.size, null);
  assert.equal(v.listing.rooms, null);
  assert.equal(
    validateListing({ ...listing("X2"), url: "http://insecure.example" }).ok,
    false,
  );
  assert.equal(
    validateListing({ ...listing("X3"), address: { street: "" } }).ok,
    false,
  );
  const snap = sync(emptySnapshot(T(0)), [v.listing], 0).snapshot;
  assert.equal(snap.listings[0].lastVerified, null);
});

test("the same property from two providers shares a canonical identity", () => {
  const a = listing("A1", { fastnum: "2001234" }),
    b = { ...listing("B9", { fastnum: "2001234" }) };
  assert.equal(canonicalKey("fasteignir", a), canonicalKey("feed", b));
  const unitA = listing("A2", {
      address: {
        street: "Hagamelur",
        number: "12",
        unit: "íbúð 0201",
        postcode: "107",
        municipality: null,
      },
    }),
    unitB = listing("B2", {
      address: {
        street: "HAGAMELUR",
        number: "12",
        unit: "Íbúð 0201",
        postcode: "107",
        municipality: "Reykjavíkurborg",
      },
    }),
    otherFlat = listing("B3", {
      address: { ...unitB.address, unit: "íbúð 0301" },
    }),
    noUnit = listing("B4", { address: { ...unitB.address, unit: null } });
  assert.equal(canonicalKey("p1", unitA), canonicalKey("p2", unitB));
  assert.notEqual(canonicalKey("p1", unitA), canonicalKey("p2", otherFlat));
  assert.equal(canonicalKey("p2", noUnit), "p:p2:B4");
});

test("freshness turns stale after twice the expected interval", () => {
  const snap = sync(emptySnapshot(T(0)), many(2), 0).snapshot,
    status = snap.providers[0];
  assert.equal(freshness(status, T(5)), "fresh");
  assert.equal(freshness(status, T(7)), "stale");
  assert.equal(freshness({ ...status, lastSuccess: null }, T(1)), "never");
});

test("filters never treat missing values as zero", () => {
  const l = {
    ...listing("F1", { size: null, rooms: null, price: null }),
    firstSeen: T(0),
  };
  assert.ok(matchesFilters(l, EMPTY_FILTERS));
  assert.equal(matchesFilters(l, { maxSize: 100 }), false);
  assert.equal(matchesFilters(l, { maxPrice: 90_000_000 }), false);
  assert.equal(matchesFilters(l, { minRooms: 1 }), false);
  const full = { ...listing("F2"), firstSeen: T(0) };
  assert.ok(
    matchesFilters(full, {
      minSize: 70,
      maxSize: 110,
      maxPrice: 90_000_000,
      types: ["apartment"],
    }),
  );
  assert.equal(matchesFilters(full, { types: ["house", "terraced"] }), false);
  assert.equal(
    matchesFilters(full, { newDays: 7 }, Date.parse(T(24 * 10))),
    false,
  );
  assert.deepEqual(
    normalizeWatchFilters({
      minSize: 110,
      maxSize: "70",
      types: ["apartment", "x"],
      minRooms: 0,
    }),
    {
      minPrice: null,
      maxPrice: null,
      minSize: 70,
      maxSize: 110,
      types: ["apartment"],
      minRooms: null,
      minBedrooms: null,
    },
  );
});

test("fixtures are deterministic, valid and clearly synthetic", () => {
  const now = new Date(Date.UTC(2026, 9, 18));
  const a = fixtureListings(FIXTURE_COUNT, now),
    b = fixtureListings(FIXTURE_COUNT, now);
  assert.deepEqual(a, b);
  assert.equal(a.length, FIXTURE_COUNT);
  assert.ok(a.every((l) => validateListing(l).ok));
  assert.ok(a.every((l) => l.url.startsWith("https://example.com/")));
  assert.ok(a.some((l) => l.location === null));
  assert.ok(a.some((l) => l.location?.precision === "approximate"));
  assert.ok(a.some((l) => l.status === "reserved"));
});

test("fasteignir.is adapter maps the documented Properties fields", () => {
  const mapped = mapFasteignirProperty(
    {
      identity: "123456",
      street_name: "Hagamelur",
      street_number: 12,
      zip_code: 107,
      latitude: 64.1453,
      longitude: -21.9566,
      category: "Fjölbýli",
      sale_or_rent: "sale",
      price: 79900000,
      size: 85.4,
      rooms: 3,
      bedrooms: 2,
      construction_year: 1962,
      openhouse_date: "2026-10-20",
      openhouse_time_start: "17:00",
      openhouse_time_end: "17:30",
      updated_at: "2026-10-17T12:00:00Z",
    },
    {
      presenceMeansActive: false,
      urlTemplate: "https://fasteignir.visir.is/property/{id}",
    },
  );
  const v = validateListing(mapped);
  assert.ok(v.ok);
  if (!v.ok) return;
  assert.equal(v.listing.status, "unknown");
  assert.deepEqual(v.listing.location, {
    coordinates: [-21.9566, 64.1453],
    precision: "exact",
  });
  assert.equal(v.listing.type, "apartment");
  assert.equal(v.listing.address.postcode, "107");
  assert.equal(v.listing.openHouse?.start, "2026-10-20T17:00:00.000Z");
  assert.equal(
    mapFasteignirProperty(
      { identity: "1", sale_or_rent: "rent" },
      { presenceMeansActive: true, urlTemplate: "https://x/{id}" },
    ),
    null,
  );
});

test("the public payload lists only advertised listings, flags staleness and strips internals", () => {
  assert.equal(buildListingsResponse(null, false, T(0)).state, "none");
  let snap = sync(emptySnapshot(T(0)), many(5), 0).snapshot;
  snap = sync(
    snap,
    [...many(4), listing("L5", { status: "sold" })],
    1,
  ).snapshot;
  snap = sync(snap, many(3), 2).snapshot; // L4 unavailable, L5 sold and absent
  const fresh = buildListingsResponse(snap, true, T(3));
  assert.equal(fresh.state, "ok");
  assert.deepEqual(fresh.listings.map((l) => l.key).sort(), [
    "test:L1",
    "test:L2",
    "test:L3",
  ]);
  assert.equal(fresh.sources[0].count, 3);
  assert.equal(fresh.monitoring, true);
  const keys = Object.keys(fresh.listings[0]);
  for (const hidden of [
    "missingRuns",
    "providerId",
    "canonical",
    "lastSeen",
    "sourceUpdated",
  ])
    assert.ok(!keys.includes(hidden), hidden);
  const stale = buildListingsResponse(snap, true, T(10));
  assert.equal(stale.state, "stale");
  assert.equal(stale.sources[0].freshness, "stale");
  assert.equal(
    stale.listings.length,
    3,
    "stale listings stay visible, with a warning",
  );
});
