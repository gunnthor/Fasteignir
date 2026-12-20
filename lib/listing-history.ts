import { isListed, type Listing } from "./listing-types";
import { comparablePrice, type PropertyHistory } from "./history";

type PriceLog = Listing["priceHistory"];
export function prices(history: PriceLog) {
  const first = history[0]?.price ?? null;
  const last = history.at(-1)?.price ?? null;
  let reductions = 0, totalCuts = 0;
  const movements = history.map(({at, price}, i) => {
    const previous = history[i-1]?.price;
    const delta = previous ? price - previous : null;
    if (delta !== null && delta < 0) {
      reductions++;
      totalCuts -= delta;
    }
    return {at, price, delta, percent: previous ? ((price - previous) / previous) * 100 : null};
  });
  const delta = first && last ? last - first : null;
  return {first, last, reductions, totalCuts, movements, delta,
    percent: delta !== null && first ? (delta / first) * 100 : null};
}

// Time between accepted sightings, excluding known gaps and the grace
// period. Never extrapolate to today from a stale feed or a publication date.
export function observedDays(l: Pick<Listing, "statusHistory" | "firstSeen" | "lastSeen">) {
  const log = l.statusHistory;
  if (!log?.length || log[0].at !== l.firstSeen) return null;
  let start: string | null = null, ms = 0;
  for (const point of log) {
    if (isListed(point)) start ??= point.at;
    else if (start) {
      if (!point.previousSeen) return null;
      ms += Date.parse(point.previousSeen) - Date.parse(start);
      start = null;
    }
  }
  if (start) ms += Date.parse(l.lastSeen) - Date.parse(start);
  return Math.floor(ms / 86_400_000);
}

// Count distinct identities only for providers that supply a sufficiently
// specific key. Do not fuse the underlying advertisements or their prices.
export function inventory(listings: Listing[]) {
  const unique = new Set<string>();
  let advertised = 0, unresolved = 0;
  for (const l of listings) {
    if (!isListed(l)) continue;
    advertised++;
    if (l.canonical.startsWith("p:")) unresolved++;
    unique.add(l.canonical);
  }
  return {advertised, distinct: unique.size, duplicateAds: advertised - unique.size, unresolved};
}

// A provider claiming "sold" is insufficient. A manual association with a
// particular registered, single-property contract must also match the
// FASTNUM. Never silently assign a subsequent sale of the same flat.
export function confirmedSale(l: Listing, history: PropertyHistory | null) {
  if (l.fixture || !l.contractId || !l.fastnum || l.fastnum !== history?.propertyId ||
      l.status !== "sold") return null;
  const sale = history.sales.find((s) => s.id === l.contractId);
  if (!sale || !sale.registered || sale.registered < sale.date ||
      sale.date < (l.publishedAt ?? l.firstSeen).slice(0,10) || sale.date > l.lastSeen.slice(0,10) ||
      !comparablePrice(sale) || sale.incomplete || sale.extreme) return null;
  const before = l.priceHistory.filter(p => p.at.slice(0,10) <= sale.date);
  const compare = (asking: number | undefined) => asking ? {
    delta: sale.price - asking, percent: (sale.price - asking) / asking * 100,
  } : null;
  return {date: sale.date, registered: sale.registered, price: sale.price,
    vsFirst: compare(before[0]?.price), vsLast: compare(before.at(-1)?.price)};
}
export type ConfirmedSale = NonNullable<ReturnType<typeof confirmedSale>>;
