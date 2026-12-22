import {
  range,
  matches,
  stats,
  groupStats,
  shiftMonths,
  type TimeIndex,
} from "./analytics";
import { median } from "./data";
import type { Filters, PeriodRow, Sale } from "./types";

// The selected period and an equally long period ending the day before it.
export function select(rows: Sale[], f: Filters, today: string) {
  const { from, to } = range(f, today);
  const days = Math.round((+new Date(to) - +new Date(from)) / 86400000) + 1,
    previousTo = new Date(+new Date(from) - 86400000)
      .toISOString()
      .slice(0, 10),
    previousFrom = new Date(+new Date(from) - days * 86400000)
      .toISOString()
      .slice(0, 10);
  const base = rows.filter((s) => matches(s, f, true)),
    current = base.filter((s) => s.date >= from && s.date <= to),
    previous =
      f.months === 0 && !f.from
        ? []
        : base.filter((s) => s.date >= previousFrom && s.date <= previousTo);
  const inDistrict = (s: Sale) => !f.district || s.district === f.district;
  return {
    from,
    to,
    base,
    current,
    previous,
    selected: current.filter(inDistrict),
    prior: previous.filter(inDistrict),
  };
}

// Three-month rolling statistics ending in each month, plus monthly volume.
export function monthlyTrend(
  rows: Sale[],
  base: Sale[],
  f: Filters,
  from: string,
  to: string,
) {
  const trend = [];
  let month =
    (from === "1900-01-01"
      ? rows.reduce((a, s) => (s.date < a ? s.date : a), to)
      : from
    ).slice(0, 7) + "-01";
  const scoped = base.filter((s) => !f.district || s.district === f.district);
  while (month <= to && trend.length < 1000) {
    const next = shiftMonths(month, 1),
      rollingFrom = shiftMonths(month, -2);
    trend.push({
      month: month.slice(0, 7),
      ...stats(
        scoped.filter(
          (s) => s.date >= rollingFrom && s.date < next && s.date <= to,
        ),
      ),
      volume: scoped.filter(
        (s) => s.date >= month && s.date < next && s.date <= to,
      ).length,
    });
    month = next;
  }
  return trend;
}

// Quarterly or annual price development (§17) of the selected sales:
// median and mean kr./m², the change from the period before, and with the
// consumer price index the median in today's money ("raunverð": each sale's
// kr./m² times CPI(latest month) / CPI(sale month)). Fewer than 5 sales: no
// price; fewer than 10: flagged and no change, as in stats(). Periods cut
// by the selected dates are marked partial.
const latestKey = (index: TimeIndex) =>
  [...index.keys()].reduce((a, b) => (b > a ? b : a), "");
export function periodTrend(
  sales: Sale[],
  unit: "quarter" | "year",
  from: string,
  to: string,
  cpi?: TimeIndex,
): PeriodRow[] {
  const key = (date: string) =>
    unit === "year"
      ? date.slice(0, 4)
      : `${date.slice(0, 4)}-Q${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1}`;
  const bounds = (k: string) => {
    if (unit === "year") return [`${k}-01-01`, `${k}-12-31`];
    const q = Number(k.slice(6));
    const start = `${k.slice(0, 4)}-${String(q * 3 - 2).padStart(2, "0")}-01`;
    const end = new Date(Date.UTC(Number(k.slice(0, 4)), q * 3, 0))
      .toISOString()
      .slice(0, 10);
    return [start, end];
  };
  const latest = cpi ? latestKey(cpi) : "";
  const base = latest ? cpi!.get(latest)! : 0;
  // The sale month's CPI, or the nearest of the three before it.
  const factor = (date: string) => {
    if (!cpi || !base) return null;
    for (let i = 0; i < 4; i++) {
      const v = cpi.get(shiftMonths(`${date.slice(0, 7)}-01`, -i).slice(0, 7));
      if (v) return base / v;
    }
    return null;
  };
  const groups = new Map<string, Sale[]>();
  for (const s of sales) {
    const k = key(s.date);
    const g = groups.get(k);
    if (g) g.push(s);
    else groups.set(k, [s]);
  }
  const rows: PeriodRow[] = [];
  let prev: PeriodRow | null = null;
  for (const k of [...groups.keys()].sort()) {
    const g = groups.get(k)!;
    const n = g.length;
    const ppms = g.map((s) => s.ppm);
    const real = g
      .map((s) => {
        const f = factor(s.date);
        return f === null ? null : s.ppm * f;
      })
      .filter((v): v is number => v !== null);
    const [start, end] = bounds(k);
    const row: PeriodRow = {
      period: k,
      count: n,
      ppm: n >= 5 ? median(ppms) : null,
      mean: n >= 5 ? ppms.reduce((a, b) => a + b, 0) / n : null,
      real: cpi && real.length >= 5 ? median(real) : null,
      change: null,
      realChange: null,
      sparse: n < 10,
      partial: start < from || end > to,
    };
    if (prev && !prev.sparse && !row.sparse) {
      if (prev.ppm && row.ppm) row.change = (row.ppm / prev.ppm - 1) * 100;
      if (prev.real && row.real)
        row.realChange = (row.real / prev.real - 1) * 100;
    }
    rows.push(row);
    prev = row;
  }
  return rows;
}

export function explore(
  rows: Sale[],
  f: Filters,
  today: string,
  includePoints: boolean,
  cpi?: TimeIndex,
) {
  const { from, to, base, current, previous, selected, prior } = select(
    rows,
    f,
    today,
  );
  const sorted = [...selected].sort(
      (a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id),
    ),
    located = sorted.filter((s) => s.coordinates),
    limit = 1500;
  return {
    summary: stats(selected, prior),
    areas: groupStats(current, previous, "district"),
    postcodes: groupStats(current, previous, "postcode"),
    municipalities: groupStats(current, previous, "municipality"),
    trend: monthlyTrend(rows, base, f, from, to),
    quarters: periodTrend(selected, "quarter", from, to, cpi),
    years: periodTrend(selected, "year", from, to, cpi),
    cpiMonth: cpi ? latestKey(cpi) || null : null,
    recent: sorted.slice(0, 40),
    points: {
      type: "FeatureCollection" as const,
      features: (includePoints ? located.slice(0, limit) : []).map((s) => ({
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates: s.coordinates! },
        properties: {
          id: s.id,
          address: s.address,
          date: s.date,
          price: s.price,
          ppm: s.ppm,
          area: s.area,
          rooms: s.rooms,
          built: s.built,
          type: s.type,
          valuation: s.valuation,
          quality: s.coordinateQuality,
          propertyId: s.propertyId,
          unitCode: s.unitCode ?? null,
          pointType: s.pointType ?? null,
          accuracy: s.accuracy ?? null,
        },
      })),
    },
    pointCount: located.length,
    pointLimit: limit,
    from,
    to,
    matchedCount: located.length,
    total: selected.length,
  };
}
