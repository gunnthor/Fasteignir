"use client";
// Quarterly and annual price development of the selected sales (§17), in
// nominal kr./m² and, with the consumer price index, in today's money. Shown
// on /markadur below the monthly table; computed in lib/explore.ts.
import { useState } from "react";
import { monthName } from "@/lib/building-history";
import { num, percent, ppm } from "@/lib/format";
import type { PeriodRow } from "@/lib/types";

const label = (p: string) =>
  /^\d{4}-Q\d$/u.test(p) ? `${p.slice(6)}. ársfj. ${p.slice(0, 4)}` : p;

export function PeriodDevelopment({
  quarters,
  years,
  cpiMonth,
}: {
  quarters: PeriodRow[];
  years: PeriodRow[];
  cpiMonth: string | null;
}) {
  const [unit, setUnit] = useState<"quarter" | "year">("quarter");
  const [all, setAll] = useState(false);
  const rows = (unit === "quarter" ? quarters : years).slice().reverse();
  const shown = all ? rows : rows.slice(0, 12);
  const real = Boolean(cpiMonth) && rows.some((r) => r.real !== null);
  return (
    <article className="panel" data-testid="period-development">
      <div className="chart-head">
        <h3>Verðþróun eftir ársfjórðungum og árum</h3>
      </div>
      <div
        className="segmented"
        role="group"
        aria-label="Tímabil"
        style={{ marginBottom: 12 }}
      >
        {(
          [
            ["quarter", "Ársfjórðungar"],
            ["year", "Ár"],
          ] as const
        ).map(([v, l]) => (
          <button
            key={v}
            aria-pressed={unit === v}
            className={unit === v ? "active" : ""}
            onClick={() => setUnit(v)}
          >
            {l}
          </button>
        ))}
      </div>
      <p className="caption">
        Miðgildi og meðaltal kaupverðs á fermetra í þinglýstum kaupsamningum
        innan síunnar, og breyting frá tímabilinu á undan.{" "}
        {real
          ? `Raunverð er nafnverð hverrar sölu fært með vísitölu neysluverðs (Hagstofa Íslands) til verðlags í ${monthName(cpiMonth!)}.`
          : "Raunverð (leiðrétt fyrir verðbólgu) birtist þegar vísitala neysluverðs er tiltæk."}{" "}
        Færri en 5 sölur: ekkert verð. * færri en 10 sölur, engin breyting
        reiknuð. ‡ tímabilið nær út fyrir valið tímabil og er aðeins að hluta
        með.
      </p>
      {rows.length === 0 ? (
        <p>Engar sölur á tímabilinu.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{unit === "quarter" ? "Ársfjórðungur" : "Ár"}</th>
                <th>Sölur</th>
                <th>Miðgildi / m²</th>
                <th>Meðaltal / m²</th>
                <th>Breyting</th>
                {real && (
                  <>
                    <th>Raunverð / m²</th>
                    <th>Raunbreyting</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.period}>
                  <td>
                    {label(r.period)}
                    {r.partial ? " ‡" : ""}
                  </td>
                  <td>
                    {num(r.count)}
                    {r.sparse ? " *" : ""}
                  </td>
                  <td>{ppm(r.ppm)}</td>
                  <td>{ppm(r.mean)}</td>
                  <td>{percent(r.change)}</td>
                  {real && (
                    <>
                      <td>{ppm(r.real)}</td>
                      <td>{percent(r.realChange)}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > 12 && (
        <button
          className="text-button"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? "Sýna aðeins 12 nýjustu" : `Sýna öll ${num(rows.length)}`}
        </button>
      )}
    </article>
  );
}
