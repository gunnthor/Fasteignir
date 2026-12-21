// Exclusion rules for Kaupskrá contracts shared by the file snapshot
// (scripts/fetch-kaupskra.ts) and the database valuation job
// (lib/valuation/jobs.ts), so both use the same comparable sales.
// METHODOLOGY.md documents the rules.
import { normalizeSale, quantile } from "./data";
import type { Sale } from "./types";

// Duplicate ids, several rows under one document (multi-property or partial
// transfers) and probable double registrations; sets `usable`.
export function flagDuplicates(
  rows: Sale[],
  records: Record<string, string>[],
) {
  const ids = new Map<string, number>(),
    documents = new Map<string, number>();
  for (const r of records) {
    ids.set(r.faerslunumer, (ids.get(r.faerslunumer) ?? 0) + 1);
    const key = r.emnr + "|" + r.skjalanumer;
    documents.set(key, (documents.get(key) ?? 0) + 1);
  }
  // Same FASTNUM, contract date and price under a second document number: most
  // likely one sale registered twice. Keep the earliest FAERSLUNUMER only.
  const twins = new Set<number>(),
    firstOf = new Map<string, string>();
  [...rows.keys()]
    .sort((a, b) => +rows[a].id - +rows[b].id)
    .forEach((i) => {
      const s = rows[i];
      if (!s.date || s.price <= 0) return;
      const key = `${s.propertyId}|${s.date}|${s.price}`,
        first = firstOf.get(key);
      if (first === undefined) firstOf.set(key, s.id);
      else if (first !== s.id) twins.add(i);
    });
  for (let i = 0; i < rows.length; i++) {
    const s = rows[i],
      raw = records[i];
    if ((ids.get(s.id) ?? 0) > 1) s.reasons.push("duplicate_id");
    if ((documents.get(raw.emnr + "|" + raw.skjalanumer) ?? 0) > 1)
      s.reasons.push("multiple_rows_per_document");
    if (twins.has(i)) s.reasons.push("probable_duplicate_registration");
    s.usable = !s.reasons.length;
  }
}

export type Fence = { n: number; lower: number; upper: number };

// Flag distribution tails within municipality/year/type. No arbitrary global
// price cutoff.
export function flagExtremePpm(rows: Sale[]): Record<string, Fence> {
  const cohorts = new Map<string, Sale[]>();
  for (const s of rows.filter((s) => s.usable)) {
    const key = `${s.municipality}|${s.year}|${s.type}`;
    const list = cohorts.get(key) ?? [];
    list.push(s);
    cohorts.set(key, list);
  }
  const fences: Record<string, Fence> = {};
  for (const [key, sales] of cohorts) {
    if (sales.length < 30) continue;
    const logs = sales.map((s) => Math.log(s.ppm)),
      q1 = quantile(logs, 0.25)!,
      q3 = quantile(logs, 0.75)!,
      iqr = q3 - q1;
    if (iqr === 0) continue;
    const lower = Math.exp(q1 - 3 * iqr),
      upper = Math.exp(q3 + 3 * iqr);
    fences[key] = { n: sales.length, lower, upper };
    for (const s of sales)
      if (s.ppm < lower || s.ppm > upper) {
        s.reasons.push("extreme_local_ppm");
        s.usable = false;
      }
  }
  return fences;
}

// Kaupskrá records (lower-case CSV field names) to cleaned sales, without
// locations: enough for the comparable-sales estimate.
export function cleanSales(records: Record<string, string>[], today: string) {
  const rows = records.map((r) => normalizeSale(r, today));
  flagDuplicates(rows, records);
  flagExtremePpm(rows);
  return rows;
}
