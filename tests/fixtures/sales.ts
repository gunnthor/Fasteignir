// Deterministic sale and observation fixtures shared by Phase 2 tests.
import type { Sale } from "../../lib/types";
import type { Observed } from "../../lib/server";

let next = 0;
export function sale(date: string, extra: Partial<Sale> = {}): Sale {
  next++;
  const s: Sale = {
    id: String(500000 + next),
    address: `Prófgata ${next}`,
    postcode: "105",
    municipality: "0000",
    municipalityName: "Reykjavík",
    heinum: String(1000000 + next),
    propertyId: String(2000000 + next),
    date,
    registered: date,
    year: +date.slice(0, 4),
    month: date.slice(0, 7),
    price: 60_000_000,
    valuation: null,
    area: 80,
    rooms: 3,
    built: 1980,
    age: 40,
    type: "apartment",
    residential: true,
    capital: true,
    usable: true,
    reasons: [],
    warnings: [],
    ppm: 0,
    coordinates: null,
    coordinateQuality: "unmatched",
    district: null,
    ...extra,
  };
  s.ppm = s.price / s.area;
  return s;
}

export function observed(
  recent: Partial<Observed["recent"][number]>[],
  {
    since = "2026-08-18",
    runs = [
      { date: "2026-09-20", bootstrap: true },
      { date: "2026-10-17", bootstrap: false },
    ],
  }: { since?: string; runs?: Partial<Observed["runs"][number]>[] } = {},
): Observed {
  return {
    trackingSince: "2026-09-20",
    generatedAt: "2026-10-17T07:00:00.000Z",
    lastRun: { date: runs.at(-1)!.date } as Observed["lastRun"],
    runs: runs as Observed["runs"],
    since,
    removed: 0,
    recent: recent.map((r) => ({
      id: "",
      propertyId: "",
      firstSeen: null,
      changedAt: null,
      date: "",
      registered: null,
      capital: true,
      residential: true,
      usable: true,
      type: "apartment",
      municipality: "0000",
      ...r,
    })),
  };
}
// The observation of an existing sale, first seen on `firstSeen`.
export const seen = (
  s: Sale,
  firstSeen: string | null,
  changedAt: string | null = null,
) => ({
  id: s.id,
  propertyId: s.propertyId,
  firstSeen,
  changedAt,
  date: s.date,
  registered: s.registered,
  type: s.type,
  municipality: s.municipality,
});

// A synthetic market for the valuation backtest (lib/valuation/backtest.ts):
// flats and houses in 101 and 200 from `from` to `to`, registered ten days
// after the contract, with a staðfang point per building. 101 is 30 %
// dearer, newer and smaller homes dearer per m², a building effect of ±4 %
// that only the forest can learn from the points, and ±2 % noise.
export function backtestMarket(n: number, from: string, to: string) {
  let seed = 11;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const span = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  return Array.from({ length: n }, (_, i) => {
    const postcode = i % 2 ? "101" : "200";
    const building = Math.floor(rand() * 40);
    const date = new Date(Date.parse(from) + rand() * span * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const registered = new Date(Date.parse(date) + 10 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const area = 45 + Math.floor(rand() * 100);
    const built = 1950 + Math.floor(rand() * 70);
    const type = i % 5 === 0 ? ("house" as const) : ("apartment" as const);
    const ppm =
      600_000 *
      (postcode === "101" ? 1.3 : 1) *
      (type === "house" ? 0.95 : 1) *
      (1 + (built - 1985) / 200) *
      (1 - (area - 100) / 600) *
      (1 + ((building % 5) - 2) / 50) *
      (1 + (rand() - 0.5) / 25);
    const s = sale(date, {
      postcode,
      type,
      registered,
      area,
      rooms: 1 + Math.floor(area / 30),
      built,
      price: Math.round(ppm * area),
      heinum: `${postcode}${String(building).padStart(4, "0")}`,
    });
    return {
      ...s,
      point: {
        lon: (postcode === "101" ? -21.94 : -21.88) + building / 2000,
        lat: (postcode === "101" ? 64.145 : 64.11) + (building % 7) / 3000,
      },
    };
  });
}
