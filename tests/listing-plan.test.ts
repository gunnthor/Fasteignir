// Listing lifecycle planning (pure). Synthetic listings only.
import assert from "node:assert/strict";
import test from "node:test";
import {
  planSync,
  priceSummary,
  listingPayload,
  payloadHash,
  type StoredListing,
} from "../lib/etl/listings/plan";
import type { ProviderListing } from "../lib/listing-types";

const listing = (
  id: string,
  price: number | null,
  extra: Partial<ProviderListing> = {},
): ProviderListing => ({
  providerId: id,
  url: `https://example.test/${id}`,
  status: "active",
  providerStatus: null,
  address: {
    street: "Prófunargata",
    number: "5",
    unit: null,
    postcode: "108",
    municipality: "Reykjavík",
  },
  location: null,
  price,
  type: "apartment",
  size: 82.4,
  rooms: 3,
  bedrooms: 2,
  built: 1966,
  fastnum: null,
  openHouse: null,
  image: null,
  sourceUpdated: null,
  ...extra,
});
const stored = (
  l: ProviderListing,
  over: Partial<StoredListing> = {},
): StoredListing => ({
  listingId: Number(l.providerId),
  providerListingId: l.providerId,
  status: "active",
  payloadHash: payloadHash(listingPayload(l)),
  currentPrice: l.price,
  lastSeenAt: "2026-12-01T00:00:00.000Z",
  missingRuns: 0,
  ...over,
});
const grace = { hours: 48, runs: 3 };

test("new, unchanged and price-reduced listings are told apart", () => {
  const a = listing("1", 99_900_000),
    b = listing("2", 50_000_000);
  const plan = planSync(
    [stored(a), stored(b)],
    [a, listing("2", 47_500_000), listing("3", 80_000_000)],
    "2026-12-02T00:00:00.000Z",
    grace,
  );
  assert.deepEqual(plan.seen, [1]);
  assert.equal(plan.inserts.length, 1);
  assert.deepEqual(plan.inserts[0].events, ["listed"]);
  assert.equal(plan.updates.length, 1);
  assert.deepEqual(
    plan.updates[0].events.map((e) => e.event),
    ["price_reduced"],
  );
  assert.deepEqual(plan.updates[0].events[0].detail, {
    from: 50_000_000,
    to: 47_500_000,
  });
  assert.equal(plan.counts.priceChanges, 1);
});

test("a missing listing is unavailable first and removed only after the grace period", () => {
  const a = listing("1", 99_900_000);
  // Missed once, seen 10 hours ago: unavailable, not removed.
  let plan = planSync(
    [stored(a, { lastSeenAt: "2026-12-01T14:00:00.000Z" })],
    [],
    "2026-12-02T00:00:00.000Z",
    grace,
  );
  assert.deepEqual(plan.missing, [
    {
      listingId: 1,
      status: "unavailable",
      missingRuns: 1,
      event: "unavailable",
    },
  ]);
  // Third miss but only 30 hours: still not removed (both conditions needed).
  plan = planSync(
    [
      stored(a, {
        status: "unavailable",
        missingRuns: 2,
        lastSeenAt: "2026-12-01T00:00:00.000Z",
      }),
    ],
    [],
    "2026-12-02T06:00:00.000Z",
    grace,
  );
  assert.equal(plan.missing[0].status, "unavailable");
  assert.equal(plan.missing[0].event, null);
  // Third miss after 50 hours: removed.
  plan = planSync(
    [
      stored(a, {
        status: "unavailable",
        missingRuns: 2,
        lastSeenAt: "2026-12-01T00:00:00.000Z",
      }),
    ],
    [],
    "2026-12-03T02:00:00.000Z",
    grace,
  );
  assert.deepEqual(plan.missing[0], {
    listingId: 1,
    status: "removed",
    missingRuns: 3,
    event: "removed",
  });
});

test("a listing seen again is restored; a removed one is relisted", () => {
  const a = listing("1", 99_900_000);
  let plan = planSync(
    [stored(a, { status: "unavailable", missingRuns: 1 })],
    [a],
    "2026-12-02T00:00:00.000Z",
    grace,
  );
  assert.equal(plan.updates[0].status, "active");
  assert.deepEqual(
    plan.updates[0].events.map((e) => e.event),
    ["seen_again"],
  );
  plan = planSync(
    [stored(a, { status: "removed", missingRuns: 5 })],
    [listing("1", 94_900_000)],
    "2026-12-20T00:00:00.000Z",
    grace,
  );
  assert.equal(plan.updates[0].relisted, true);
  assert.deepEqual(
    plan.updates[0].events.map((e) => e.event),
    ["relisted", "price_reduced"],
  );
  assert.equal(plan.counts.relisted, 1);
});

test("removed and confirmed-sold listings are not touched when absent", () => {
  const a = listing("1", 1),
    b = listing("2", 2);
  const plan = planSync(
    [stored(a, { status: "removed" }), stored(b, { status: "sold_confirmed" })],
    [],
    "2026-12-20T00:00:00.000Z",
    grace,
  );
  assert.deepEqual(plan.missing, []);
});

test("provider statuses and hidden prices produce their own events", () => {
  const a = listing("1", 60_000_000);
  const plan = planSync(
    [stored(a)],
    [listing("1", null, { status: "reserved" })],
    "2026-12-02T00:00:00.000Z",
    grace,
  );
  assert.equal(plan.updates[0].status, "reserved");
  assert.deepEqual(
    plan.updates[0].events.map((e) => e.event),
    ["reserved", "price_hidden"],
  );
  const sold = planSync(
    [],
    [listing("9", 1_000_000, { status: "sold" })],
    "2026-12-02T00:00:00.000Z",
    grace,
  );
  assert.equal(sold.inserts[0].status, "sold_reported");
  assert.deepEqual(sold.inserts[0].events, ["listed", "sold_reported"]);
});

test("open-house times do not count as a change; other fields do", () => {
  const a = listing("1", 60_000_000);
  const withOpen = listing("1", 60_000_000, {
    openHouse: { start: "2026-12-05T12:00:00Z", end: null },
  });
  assert.deepEqual(
    planSync([stored(a)], [withOpen], "2026-12-02T00:00:00.000Z", grace).seen,
    [1],
  );
  const bigger = listing("1", 60_000_000, { size: 90 });
  const plan = planSync(
    [stored(a)],
    [bigger],
    "2026-12-02T00:00:00.000Z",
    grace,
  );
  assert.deepEqual(
    plan.updates[0].events.map((e) => e.event),
    ["details_changed"],
  );
  assert.ok(plan.updates[0].payload);
});

test("price summary counts reductions and the total change", () => {
  const s = priceSummary([
    { at: "2026-01-12", price: 109_900_000 },
    { at: "2026-02-03", price: 104_900_000 },
    { at: "2026-03-17", price: 99_900_000 },
  ]);
  assert.equal(s.reductions, 2);
  assert.equal(s.reducedBy, 10_000_000);
  assert.equal(s.totalChange, -10_000_000);
  assert.ok(Math.abs(s.totalChangePct! + 9.099) < 0.01);
});
