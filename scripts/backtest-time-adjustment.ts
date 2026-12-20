/**
 * Does adjusting comparables with a published house price index improve the
 * comparable-sales estimator? Same rolling-origin design and test set as
 * scripts/backtest-comparables.ts (default 24-month lookback), run twice:
 * unchanged, and with Hagstofa's capital-area index (multi-flat for
 * apartments, single-flat for houses) moving each comparable to the latest
 * index month published by the valuation date. Needs DATABASE_URL with
 * core.index_values loaded (job hagstofa_indices). Writes
 * data/evaluation/time-adjustment.json.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { estimate, shiftMonths, type TimeIndex } from "../lib/analytics";
import { median } from "../lib/data";
import { closePool, getPool } from "../lib/db/pool";
import type { Sale } from "../lib/types";

type Result = {
  variant: string;
  type: string;
  quarter: string;
  actual: number;
  central: number | null;
  low: number | null;
  high: number | null;
};

function metrics(results: Result[]) {
  const ok = results.filter((r) => r.central !== null);
  const ape = ok.map((r) => (Math.abs(r.central! - r.actual) / r.actual) * 100);
  const signed = ok.map((r) => ((r.central! - r.actual) / r.actual) * 100);
  return {
    tested: results.length,
    estimated: ok.length,
    medianAbsolutePercentageError: median(ape),
    within10Percent: ok.length
      ? ape.filter((e) => e <= 10).length / ok.length
      : null,
    medianSignedPercentageError: median(signed),
    bandCoverage: ok.length
      ? ok.filter((r) => r.actual >= r.low! && r.actual <= r.high!).length /
        ok.length
      : null,
  };
}

async function loadIndex(series: string): Promise<TimeIndex> {
  const r = await getPool().query<{ period: string; value: number }>(
    "SELECT to_char(period, 'YYYY-MM') AS period, value FROM core.index_values WHERE series_code = $1",
    [series],
  );
  if (!r.rowCount)
    throw Error(`No values for ${series}; run the hagstofa_indices job first`);
  return new Map(r.rows.map((x) => [x.period, Number(x.value)]));
}

async function main() {
  const indices = {
    apartment: await loadIndex("house_price_capital_multi"),
    house: await loadIndex("house_price_capital_single"),
  };
  const audit = JSON.parse(
    gunzipSync(await readFile("data/processed/audit.json.gz")).toString(),
  ) as Sale[];
  const rows = audit
    .filter(
      (s) =>
        s.capital &&
        s.residential &&
        s.reasons.every((r) => r === "extreme_local_ppm") &&
        s.built &&
        s.rooms,
    )
    .map((s) => ({ ...s, usable: true }));
  const latest = rows.reduce((a, s) => (s.date > a ? s.date : a), "");
  const month = Number(latest.slice(5, 7));
  const end = `${latest.slice(0, 4)}-${String(month - ((month - 1) % 3)).padStart(2, "0")}-01`;
  const quarters: string[] = [];
  for (let i = 8; i >= 1; i--) quarters.push(shiftMonths(end, -3 * i));
  const results: Result[] = [];
  for (const start of quarters) {
    const stop = shiftMonths(start, 3);
    const known = rows.filter(
      (s) => s.registered && s.registered < start && !s.reasons.length,
    );
    const test = rows.filter((s) => s.date >= start && s.date < stop);
    for (const s of test) {
      const subject = {
        propertyId: s.propertyId,
        postcode: s.postcode,
        type: s.type as "apartment" | "house",
        area: s.area,
        rooms: s.rooms!,
        built: s.built!,
      };
      for (const variant of ["unadjusted", "index_adjusted"] as const) {
        const r = estimate(
          known,
          subject,
          s.date,
          variant === "index_adjusted"
            ? { timeIndex: indices[subject.type] }
            : {},
        );
        results.push({
          variant,
          type: s.type,
          quarter: start.slice(0, 7),
          actual: s.price,
          central: r.available ? r.central : null,
          low: r.available ? r.low : null,
          high: r.available ? r.high : null,
        });
      }
    }
    console.error(`${start}: ${test.length} test sales`);
  }
  const by = (variant: string, key?: "type" | "quarter") =>
    key
      ? Object.fromEntries(
          [...new Set(results.map((r) => r[key]))].map((k) => [
            k,
            metrics(
              results.filter((r) => r.variant === variant && r[key] === k),
            ),
          ]),
        )
      : metrics(results.filter((r) => r.variant === variant));
  const output = {
    generatedAt: new Date().toISOString(),
    method:
      "Comparable-sales estimator (lib/analytics estimate, lookback 24), with and without Hagstofa index time adjustment",
    indices: {
      apartment: "VIS01106 RI_cap_mult",
      house: "VIS01106 RI_cap_single",
    },
    quarters: quarters.map((q) => q.slice(0, 7)),
    overall: {
      unadjusted: by("unadjusted"),
      index_adjusted: by("index_adjusted"),
    },
    byType: {
      unadjusted: by("unadjusted", "type"),
      index_adjusted: by("index_adjusted", "type"),
    },
    byQuarter: {
      unadjusted: by("unadjusted", "quarter"),
      index_adjusted: by("index_adjusted", "quarter"),
    },
    limitations: [
      "Index values are today's revised series, not the vintages published at each origin.",
      "The capital-area index is one series for the whole region; local trends can differ.",
    ],
  };
  await mkdir("data/evaluation", { recursive: true });
  await writeFile(
    "data/evaluation/time-adjustment.json",
    JSON.stringify(output, null, 2) + "\n",
  );
  console.log(
    JSON.stringify({ overall: output.overall, byType: output.byType }, null, 2),
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => closePool());
