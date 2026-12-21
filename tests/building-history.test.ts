// "Saga hússins" timeline and archive links (synthetic data).
import assert from "node:assert/strict";
import test from "node:test";
import {
  archiveSearches,
  buildTimeline,
  inPresentMoney,
  monthName,
} from "../lib/building-history";
import type { HistoryEntry } from "../lib/history";

const sale = (date: string, price: number, extra: Partial<HistoryEntry> = {}) =>
  ({
    id: date,
    date,
    registered: null,
    price,
    area: 80,
    rooms: 3,
    built: 1966,
    type: "apartment",
    unitCode: "010101",
    valuation: null,
    bundle: 0,
    bundleTypes: [],
    unsuitable: false,
    incomplete: false,
    extreme: false,
    duplicates: [],
    usable: true,
    ...extra,
  }) as HistoryEntry;
const cpi = new Map([
  ["2006-03", 250],
  ["2016-06", 430],
  ["2026-11", 696.6],
]);

test("registered prices are shown in today's money only where the CPI covers the month", () => {
  assert.ok(
    Math.abs(inPresentMoney(20_000_000, "2006-03-15", cpi)! - 55_728_000) < 1,
  );
  assert.equal(inPresentMoney(20_000_000, "1999-01-01", cpi), null);
  assert.equal(inPresentMoney(20_000_000, "2006-03-15", undefined), null);
  assert.equal(monthName("2026-11"), "nóvember 2026");
});

test("timeline: construction, contracts, advertisements and renovation claims, newest first", () => {
  const events = buildTimeline(
    {
      sales: [
        sale("2006-03-15", 20_000_000),
        sale("2016-06-01", 0),
        sale("2026-01-10", 60_000_000, { bundle: 1 }),
      ],
    },
    {
      listings: [
        {
          listingId: 1,
          source: "Prófunarvefur",
          url: "https://example.test/1",
          status: "removed",
          firstSeen: "2025-11-01T10:00:00Z",
          lastSeen: "2025-12-01T10:00:00Z",
          removedAt: "2025-12-03T10:00:00Z",
          soldPrice: null,
          soldDate: null,
          areaM2: 80,
          agency: null,
          prices: [{ at: "2025-11-01T10:00:00Z", price: 62_900_000 }],
          events: [],
          summary: null as never,
        },
      ],
      renovations: [
        {
          id: 1,
          submittedBy: null,
          sourceLabel: null,
          reviewNote: null,
          component: "windows",
          action: "replacement",
          scope: "whole",
          stage: "completed",
          extent: "full",
          yearFrom: 2019,
          yearTo: null,
          estimated: false,
          confidence: "high",
          sourceKind: "listing",
          verification: "unverified",
          publishedAt: null,
        },
      ],
    },
    cpi,
  );
  assert.deepEqual(
    events.map((e) => [e.category, e.date]),
    [
      ["sale", "2026-01-10"],
      ["listing", "2025-12-03"],
      ["listing", "2025-11-01"],
      ["renovation", "2019-01-01"],
      ["sale", "2016-06-01"],
      ["sale", "2006-03-15"],
      ["construction", "1966-01-01"],
    ],
  );
  assert.equal(events[0].summary, "Seld ásamt einni annarri eign");
  assert.equal(events[0].real, undefined); // 2026-01 not in the synthetic CPI
  assert.equal(events[2].nominal, 62_900_000);
  assert.equal(events[2].real, undefined); // asking prices are never inflated
  assert.equal(events[3].summary, "Gluggar: endurnýjun");
  assert.equal(events[3].confidence, "unverified");
  assert.equal(events[4].nominal, undefined); // no price registered
  assert.ok(events[5].real! > events[5].nominal!);
});

test("archive searches: exact phrases, deduplicated, oldest first", () => {
  const links = archiveSearches([
    "Framnesvegur 22",
    "Framnesvegi 22",
    "Framnesvegur 22",
    "",
  ]);
  assert.equal(links.length, 2);
  assert.equal(
    links[1].href,
    "https://timarit.is/search?q=%22Framnesvegi%2022%22&sort=date",
  );
});
