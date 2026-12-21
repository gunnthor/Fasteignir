"use client";
// Verðmatssaga as a chart (§8.4 "Historical estimated value chart", §18):
// the comparable-sales estimate with its range over time, and for reference
// the asking price and the user's own purchase price when known. Dates are
// unevenly spaced (the history stores changes only), so the x axis is time.
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { date, num, numberIS } from "@/lib/format";

export type ValuationPoint = {
  on: string; // YYYY-MM-DD
  central: number;
  low: number;
  high: number;
};

const t = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "maí",
  "jún",
  "júl",
  "ágú",
  "sep",
  "okt",
  "nóv",
  "des",
];
const tick = (ms: number) => {
  const d = new Date(ms);
  return `${d.getUTCDate()}. ${MONTHS[d.getUTCMonth()]}`;
};
const millions = (v: number) => `${numberIS(v / 1e6, 1)} m.`;

export function ValuationChart({
  points,
  asking,
  purchase,
}: {
  points: ValuationPoint[];
  asking?: number | null;
  purchase?: number | null;
}) {
  // With one point the line is a single dot; extend it to today so the range
  // is visible.
  const rows = points.map((p) => ({
    x: t(p.on),
    central: p.central,
    band: [p.low, p.high] as [number, number],
    on: p.on,
  }));
  if (rows.length === 1)
    rows.push({ ...rows[0], x: Math.max(rows[0].x + 86_400_000, Date.now()) });
  const values = points.flatMap((p) => [p.low, p.high]);
  if (asking) values.push(asking);
  if (purchase) values.push(purchase);
  const lo = Math.min(...values),
    hi = Math.max(...values),
    pad = Math.max((hi - lo) * 0.08, hi * 0.02);
  return (
    <div
      className="chart"
      role="img"
      aria-label={`Áætlað markaðsverð frá ${date(points[0].on)} til ${date(points.at(-1)!.on)}: nýjast ${num(points.at(-1)!.central)} kr.`}
      data-testid="valuation-chart"
      style={{ height: 240 }}
    >
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={rows} margin={{ top: 8, right: 12, left: 0 }}>
          <CartesianGrid
            strokeDasharray="3 4"
            vertical={false}
            stroke="var(--line)"
          />
          <XAxis
            dataKey="x"
            type="number"
            scale="time"
            domain={["dataMin", "dataMax"]}
            tickFormatter={tick}
            tick={{ fontSize: "0.875rem", fill: "var(--muted)" }}
            minTickGap={40}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            width={64}
            domain={[Math.max(0, lo - pad), hi + pad]}
            tickFormatter={millions}
            tick={{ fontSize: "0.875rem", fill: "var(--muted)" }}
            axisLine={false}
            tickLine={false}
          />
          <Tooltip
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const r = payload[0].payload as (typeof rows)[number];
              return (
                <div className="chart-tooltip">
                  <strong>{date(r.on)}</strong>
                  <p>{num(r.central)} kr.</p>
                  <small>
                    Bil {num(r.band[0])}–{num(r.band[1])} kr.
                  </small>
                </div>
              );
            }}
          />
          <Area
            dataKey="band"
            type="stepAfter"
            stroke="none"
            fill="var(--series-a)"
            fillOpacity={0.12}
            isAnimationActive={false}
          />
          <Line
            dataKey="central"
            type="stepAfter"
            stroke="var(--series-a)"
            strokeWidth={2.5}
            dot={{ r: 3 }}
            isAnimationActive={false}
          />
          {asking ? (
            <ReferenceLine
              y={asking}
              stroke="var(--series-b)"
              strokeDasharray="5 4"
              label={{
                value: `Ásett verð ${millions(asking)}`,
                position: "insideTopLeft",
                fill: "var(--series-b)",
                fontSize: 13,
              }}
            />
          ) : null}
          {purchase ? (
            <ReferenceLine
              y={purchase}
              stroke="var(--muted)"
              strokeDasharray="2 4"
              label={{
                value: `Kaupverð ${millions(purchase)}`,
                position: "insideBottomLeft",
                fill: "var(--muted)",
                fontSize: 13,
              }}
            />
          ) : null}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
