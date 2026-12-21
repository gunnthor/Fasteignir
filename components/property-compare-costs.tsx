"use client";
// Ownership cost comparison (§16): the user's purchase offer, immediate
// renovation and maintenance per property, totalled side by side. Nothing is
// assumed: defaults are only figures the user already has (asking price or
// estimate as a starting offer, a one-unit maintenance plan's forecast).
import { useActionState, useMemo, useState } from "react";
import styles from "@/components/admin.module.css";
import own from "@/components/property-compare.module.css";
import { num } from "@/lib/format";
import {
  marks,
  monthlySavings,
  ownershipCost,
  type CostInput,
  type CostInputs,
  type Mark,
} from "@/lib/property-compare";
import { saveComparisonAction } from "@/app/samanburdur/eignir/actions";

export type CostColumn = {
  fastnum: string;
  label: string;
  // Starting values, already the user's own or public figures.
  offer: number | null;
  offerSource: string | null;
  five: number | null;
  ten: number | null;
  maintenanceSource: string | null;
};

type Draft = {
  offer: string;
  immediate: string;
  five: string;
  ten: string;
  offerReflectsRenovation: boolean;
};
const show = (n: number | null) => (n === null ? "" : String(n));
const parse = (s: string): number | null => {
  const t = s.replace(/[.\s]/gu, "").replace(",", ".");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : NaN;
};
const kr = (n: number | null) => (n === null ? "—" : `${num(n)} kr.`);
const MARK_LABEL: Record<Exclude<Mark, null>, string> = {
  low: "lægst",
  high: "hæst",
};

export function PropertyCompareCosts({
  columns,
  saved,
  savedId,
  savedName,
}: {
  columns: CostColumn[];
  saved: CostInputs;
  savedId: number | null;
  savedName: string | null;
}) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
    Object.fromEntries(
      columns.map((c) => {
        const s = saved[c.fastnum];
        return [
          c.fastnum,
          {
            offer: show(s ? s.offer : c.offer),
            immediate: show(s ? s.immediate : null),
            five: show(s ? s.five : c.five),
            ten: show(s ? s.ten : c.ten),
            offerReflectsRenovation: s?.offerReflectsRenovation ?? false,
          },
        ];
      }),
    ),
  );
  const [state, action, pending] = useActionState(
    saveComparisonAction,
    undefined,
  );
  const set = (f: string, k: keyof Draft, v: string | boolean) =>
    setDrafts((d) => ({ ...d, [f]: { ...d[f], [k]: v } }));

  const computed = useMemo(() => {
    const inputs: Record<string, CostInput | null> = {};
    const errors: Record<string, string> = {};
    for (const c of columns) {
      const d = drafts[c.fastnum];
      const v = {
        offer: parse(d.offer),
        immediate: parse(d.immediate),
        five: parse(d.five),
        ten: parse(d.ten),
      };
      if (Object.values(v).some((x) => Number.isNaN(x))) {
        errors[c.fastnum] = "Sláðu inn upphæðir í heilum krónum.";
        inputs[c.fastnum] = null;
      } else if (v.five !== null && v.ten !== null && v.ten < v.five) {
        errors[c.fastnum] =
          "10 ára viðhald inniheldur fyrstu 5 árin og getur ekki verið lægra.";
        inputs[c.fastnum] = null;
      } else
        inputs[c.fastnum] = {
          ...v,
          offerReflectsRenovation: d.offerReflectsRenovation,
        };
    }
    const results = columns.map((c) =>
      inputs[c.fastnum] ? ownershipCost(inputs[c.fastnum]!) : null,
    );
    return {
      inputs,
      errors,
      results,
      savings: monthlySavings(results),
      totalMarks: marks(
        results.map((r) => r?.total ?? null),
        { share: 0.05 },
      ),
      monthlyMarks: marks(
        results.map((r) => r?.monthlyMaintenance ?? null),
        { share: 0.1 },
      ),
    };
  }, [columns, drafts]);

  const valid = Object.keys(computed.errors).length === 0;
  const payload = JSON.stringify(
    Object.fromEntries(
      Object.entries(computed.inputs).filter(([, v]) => v !== null),
    ),
  );
  const cell = (m: Mark) => (m ? `num ${own[m]}` : "num");
  const tag = (m: Mark) =>
    m ? <small className={own.tag}>{MARK_LABEL[m]}</small> : null;

  return (
    <section aria-labelledby="costs-heading">
      <h2 id="costs-heading">Kaup- og viðhaldskostnaður</h2>
      <p>
        Þínar forsendur, í krónum á nafnverði. Kaupverð, endurbætur og viðhald
        eru talin sér; áætlað markaðsverð er aðeins viðmið og er ekki lagt við.
        Upphafsgildi tilboðs er ásett verð (eða áætlað verð ef eignin er ekki í
        auglýsingu) og viðhald kemur úr viðhaldsáætlun eignarinnar ef hún er
        fyrir eina íbúð; breyttu öllu eftir þörfum.
      </p>
      <p className="micro">
        Áætlað markaðsverð tekur ekki tillit til ástands eignar, svo viðhald er
        ekki dregið frá því. Ef kauptilboðið er þegar lækkað vegna nauðsynlegra
        endurbóta, merktu við „Tilboðið tekur mið af endurbótum“ svo þær séu
        ekki taldar tvisvar.
      </p>
      <div className={styles.scroll}>
        <table className={`${styles.table} ${own.table}`}>
          <thead>
            <tr>
              <th scope="col">Forsenda</th>
              {columns.map((c) => (
                <th key={c.fastnum} scope="col">
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(
              [
                ["offer", "Væntanlegt kauptilboð"],
                ["immediate", "Endurbætur strax eftir kaup"],
                ["five", "Annað viðhald næstu 5 ár"],
                ["ten", "Annað viðhald næstu 10 ár"],
              ] as const
            ).map(([k, label]) => (
              <tr key={k}>
                <th scope="row">{label}</th>
                {columns.map((c) => (
                  <td key={c.fastnum}>
                    <input
                      aria-label={`${label}, ${c.label}`}
                      inputMode="numeric"
                      size={13}
                      value={drafts[c.fastnum][k]}
                      onChange={(e) => set(c.fastnum, k, e.target.value)}
                      data-testid={`cost-${k}-${c.fastnum}`}
                    />
                    {k === "offer" && c.offerSource && (
                      <>
                        <br />
                        <small>{c.offerSource}</small>
                      </>
                    )}
                    {k === "ten" && c.maintenanceSource && (
                      <>
                        <br />
                        <small>{c.maintenanceSource}</small>
                      </>
                    )}
                  </td>
                ))}
              </tr>
            ))}
            <tr>
              <th scope="row">Tilboðið tekur mið af endurbótum</th>
              {columns.map((c) => (
                <td key={c.fastnum}>
                  <input
                    type="checkbox"
                    aria-label={`Tilboðið tekur mið af endurbótum, ${c.label}`}
                    checked={drafts[c.fastnum].offerReflectsRenovation}
                    onChange={(e) =>
                      set(
                        c.fastnum,
                        "offerReflectsRenovation",
                        e.target.checked,
                      )
                    }
                  />
                </td>
              ))}
            </tr>
          </tbody>
          <tbody data-testid="cost-results">
            <tr>
              <th scope="row">Kaupverð</th>
              {computed.results.map((r, i) => (
                <td key={columns[i].fastnum} className="num">
                  {computed.errors[columns[i].fastnum] ? (
                    <span className={styles.error} role="alert">
                      {computed.errors[columns[i].fastnum]}
                    </span>
                  ) : (
                    kr(r?.acquisition ?? null)
                  )}
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row">Endurbætur taldar með</th>
              {computed.results.map((r, i) => (
                <td key={columns[i].fastnum} className="num">
                  {r ? kr(r.renovationCounted) : "—"}
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row">Viðhald næstu 10 ár</th>
              {computed.results.map((r, i) => (
                <td key={columns[i].fastnum} className="num">
                  {kr(r?.maintenanceTen ?? null)}
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row">Samtals kaup og viðhald (10 ár, nafnverð)</th>
              {computed.results.map((r, i) => (
                <td
                  key={columns[i].fastnum}
                  className={cell(computed.totalMarks[i])}
                  data-testid={`cost-total-${columns[i].fastnum}`}
                >
                  {r?.total != null ? (
                    <strong>{kr(r.total)}</strong>
                  ) : r ? (
                    <small>Vantar {r.missing.join(" og ")}</small>
                  ) : (
                    "—"
                  )}
                  {tag(computed.totalMarks[i])}
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row">Viðhald á mánuði (endurbætur + 10 ár ÷ 120)</th>
              {computed.results.map((r, i) => (
                <td
                  key={columns[i].fastnum}
                  className={cell(computed.monthlyMarks[i])}
                >
                  {kr(r?.monthlyMaintenance ?? null)}
                  {tag(computed.monthlyMarks[i])}
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row">Sparnaður á mánuði miðað við dýrasta viðhald</th>
              {computed.savings.map((s, i) => (
                <td
                  key={columns[i].fastnum}
                  className="num"
                  data-testid={`cost-saving-${columns[i].fastnum}`}
                >
                  {kr(s)}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>

      <form action={action} className={styles.card}>
        <h3>{savedId ? "Vista breytingar" : "Vista samanburðinn"}</h3>
        <input type="hidden" name="id" value={savedId ?? ""} />
        <input
          type="hidden"
          name="fastnums"
          value={columns.map((c) => c.fastnum).join(",")}
        />
        <input type="hidden" name="inputs" value={payload} />
        <p className={styles.inline} style={{ flexWrap: "wrap" }}>
          <label>
            Heiti{" "}
            <input
              name="name"
              maxLength={80}
              required
              defaultValue={savedName ?? ""}
              placeholder="T.d. Íbúðir í Hlíðunum"
            />
          </label>
          <button className={styles.small} disabled={pending || !valid}>
            {savedId ? "Vista breytingar" : "Vista"}
          </button>
          {savedId && (
            <button
              className={styles.small}
              name="asNew"
              value="1"
              disabled={pending || !valid}
            >
              Vista sem nýjan
            </button>
          )}
        </p>
        <small>
          Aðeins þú sérð vistaða samanburði. Eignir í vistuðum samanburði fá
          daglegt verðmat eins og eignir í Mínum eignum.
        </small>
        {state?.error && (
          <p className={styles.error} role="alert">
            {state.error}
          </p>
        )}
      </form>
    </section>
  );
}
