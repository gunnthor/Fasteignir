"use client";
// The property's own sales against the area's house price index (§19 "Price
// development", lib/property-overview.ts priceDevelopment): the index path
// started at the first plotted sale, the registered sale prices, and today's
// estimate with its range. Nominal krónur; one y axis. The table under the
// chart gives the same numbers.
import {
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { date, num, numberIS, percent } from "@/lib/format";
import type { PriceDevelopment } from "@/lib/property-overview";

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
const monthLabel = (ym: string) =>
  `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const millions = (v: number) => `${numberIS(v / 1e6, v >= 1e8 ? 0 : 1)} m.`;

type Row = {
  x: number;
  index?: number;
  month?: string;
  sale?: number;
  saleDate?: string;
  implied?: number | null;
  estimate?: number;
  low?: number;
  high?: number;
};

// A diamond for today's estimate, so it differs from the sale dots by shape
// as well as colour.
function Diamond(props: { cx?: number; cy?: number }) {
  const { cx, cy } = props;
  if (cx == null || cy == null) return null;
  return (
    <path
      d={`M${cx} ${cy - 7} L${cx + 7} ${cy} L${cx} ${cy + 7} L${cx - 7} ${cy} Z`}
      fill="var(--text)"
      stroke="var(--panel)"
      strokeWidth={2}
    />
  );
}

export function PriceDevelopmentChart({
  development: d,
  estimate,
  asOf,
}: {
  development: PriceDevelopment;
  estimate: { central: number; low: number; high: number } | null;
  asOf: string;
}) {
  const rows: Row[] = [
    ...d.line.map((p) => ({
      x: t(`${p.month}-01`),
      index: p.value,
      month: p.month,
    })),
    ...d.sales.map((s) => ({
      x: t(s.date),
      sale: s.price,
      saleDate: s.date,
      implied: s.implied,
    })),
    ...(estimate
      ? [
          {
            x: t(asOf),
            estimate: estimate.central,
            low: estimate.low,
            high: estimate.high,
          },
        ]
      : []),
  ].sort((a, b) => a.x - b.x);
  const values = [
    ...d.line.map((p) => p.value),
    ...d.sales.map((s) => s.price),
    ...(estimate ? [estimate.low, estimate.high] : []),
  ];
  // Round ticks (1, 2 or 5 times a power of ten, in krónur) around the data.
  const lo = Math.min(...values),
    hi = Math.max(...values);
  const rough = Math.max((hi - lo) / 4, hi * 0.02);
  const power = 10 ** Math.floor(Math.log10(rough));
  const step =
    [1, 2, 5, 10].map((m) => m * power).find((v) => v >= rough) ?? rough;
  const ticks: number[] = [];
  for (
    let v = Math.max(0, Math.floor(lo / step) * step);
    v <= Math.ceil(hi / step) * step + step / 2;
    v += step
  )
    ticks.push(v);
  // A little room at both ends so the first sale and the estimate are whole.
  const span = Math.max(rows.at(-1)!.x, t(asOf)) - rows[0].x;
  const first = rows[0].x - span * 0.025,
    last = Math.max(rows.at(-1)!.x, t(asOf)) + span * 0.025;
  const years = (last - first) / (365.25 * 86_400_000);
  // Ticks on 1 January (every 1, 2, 5 or 10 years), or on quarters when the
  // span is short.
  const xTicks: number[] = [];
  const from = new Date(first),
    to = new Date(last);
  if (years > 3) {
    const every = [1, 2, 5, 10].find((n) => years / n <= 8) ?? 10;
    for (
      let y = Math.ceil(from.getUTCFullYear() / every) * every;
      y <= to.getUTCFullYear();
      y += every
    ) {
      const x = Date.UTC(y, 0, 1);
      if (x >= first && x <= last) xTicks.push(x);
    }
  } else
    for (
      let m = from.getUTCFullYear() * 12 + from.getUTCMonth() + 1;
      m <= to.getUTCFullYear() * 12 + to.getUTCMonth();
      m++
    )
      if (m % 3 === 0) xTicks.push(Date.UTC(Math.floor(m / 12), m % 12, 1));
  const tick = (ms: number) => {
    const day = new Date(ms);
    return years > 3
      ? String(day.getUTCFullYear())
      : `${MONTHS[day.getUTCMonth()]} ${day.getUTCFullYear()}`;
  };
  const end = d.line.at(-1)!;
  return (
    <figure className="price-development" data-testid="price-development">
      <ul className="chart-legend" aria-hidden>
        <li>
          <span className="legend-line" /> Ef eignin hefði fylgt vísitölunni
        </li>
        <li>
          <span className="legend-dot" /> Skráð söluverð
        </li>
        {estimate && (
          <li>
            <span className="legend-diamond" /> Áætlað markaðsverð í dag
          </li>
        )}
      </ul>
      <div
        className="chart"
        role="img"
        aria-label={`Söluverð eignarinnar og vísitala íbúðaverðs frá ${date(d.anchor.date)}: ef eignin hefði fylgt vísitölunni væri hún um ${num(Math.round(end.value / 1e5) * 1e5)} kr. í ${monthLabel(end.month)}.`}
        style={{ height: 260 }}
      >
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={rows} margin={{ top: 10, right: 16, left: 0 }}>
            <CartesianGrid
              strokeDasharray="3 4"
              vertical={false}
              stroke="var(--line)"
            />
            <XAxis
              dataKey="x"
              type="number"
              scale="time"
              domain={[first, last]}
              ticks={xTicks}
              tickFormatter={tick}
              tick={{ fontSize: "0.875rem", fill: "var(--muted)" }}
              minTickGap={36}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              width={64}
              domain={[ticks[0], ticks.at(-1)!]}
              ticks={ticks}
              tickFormatter={millions}
              tick={{ fontSize: "0.875rem", fill: "var(--muted)" }}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip
              cursor={{ stroke: "var(--muted)", strokeDasharray: "3 3" }}
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const r = payload[0].payload as Row;
                if (r.sale !== undefined)
                  return (
                    <div className="chart-tooltip">
                      <strong>Sala {date(r.saleDate!)}</strong>
                      <p>{num(r.sale)} kr.</p>
                      {r.implied != null && r.saleDate !== d.anchor.date && (
                        <small>
                          Vísitöluleið {num(Math.round(r.implied))} kr. (
                          {percent((r.sale / r.implied - 1) * 100)})
                        </small>
                      )}
                    </div>
                  );
                if (r.estimate !== undefined)
                  return (
                    <div className="chart-tooltip">
                      <strong>Áætlað markaðsverð í dag</strong>
                      <p>{num(Math.round(r.estimate / 1e5) * 1e5)} kr.</p>
                      <small>
                        Bil {num(Math.round(r.low! / 1e5) * 1e5)}–
                        {num(Math.round(r.high! / 1e5) * 1e5)} kr.
                      </small>
                    </div>
                  );
                return (
                  <div className="chart-tooltip">
                    <strong>{monthLabel(r.month!)}</strong>
                    <p>{num(Math.round(r.index! / 1e5) * 1e5)} kr.</p>
                    <small>ef eignin hefði fylgt vísitölunni</small>
                  </div>
                );
              }}
            />
            {estimate && (
              <ReferenceLine
                segment={[
                  { x: t(asOf), y: estimate.low },
                  { x: t(asOf), y: estimate.high },
                ]}
                stroke="var(--text)"
                strokeWidth={2}
                ifOverflow="extendDomain"
              />
            )}
            <Line
              dataKey="index"
              type="linear"
              stroke="var(--series-a)"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4 }}
              connectNulls
              isAnimationActive={false}
            />
            <Line
              dataKey="sale"
              stroke="none"
              dot={{
                r: 5,
                fill: "var(--series-b)",
                stroke: "var(--panel)",
                strokeWidth: 2,
              }}
              activeDot={{
                r: 7,
                fill: "var(--series-b)",
                stroke: "var(--panel)",
                strokeWidth: 2,
              }}
              isAnimationActive={false}
            />
            {estimate && (
              <Line
                dataKey="estimate"
                stroke="none"
                dot={<Diamond />}
                activeDot={<Diamond />}
                isAnimationActive={false}
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <details className="table-toggle">
        <summary>Sýna sem töflu</summary>
        <div className="table-wrap">
          <table className="data-table" data-testid="price-development-table">
            <thead>
              <tr>
                <th scope="col">Dagsetning</th>
                <th scope="col">Söluverð</th>
                <th scope="col">Eftir vísitölu</th>
                <th scope="col">Munur</th>
              </tr>
            </thead>
            <tbody>
              {d.sales.map((s) => (
                <tr key={s.id}>
                  <td>{date(s.date)}</td>
                  <td>{num(s.price)} kr.</td>
                  <td>
                    {s.implied == null
                      ? "—"
                      : `${num(Math.round(s.implied))} kr.`}
                  </td>
                  <td>
                    {s.implied == null || s.date === d.anchor.date
                      ? "—"
                      : percent((s.price / s.implied - 1) * 100)}
                  </td>
                </tr>
              ))}
              <tr>
                <td>{monthLabel(end.month)}</td>
                <td>—</td>
                <td>{num(Math.round(end.value))} kr.</td>
                <td>—</td>
              </tr>
              {estimate && (
                <tr>
                  <td>{date(asOf)} (mat)</td>
                  <td>{num(Math.round(estimate.central / 1e5) * 1e5)} kr.</td>
                  <td>—</td>
                  <td>{percent((estimate.central / end.value - 1) * 100)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
