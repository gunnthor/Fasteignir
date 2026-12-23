"use client";
// Own scenario assumptions on top of the comparable-sales estimate
// (MASTER_PROMPT §8.4): renovated kitchen or bathroom, new windows or roof,
// poor interior condition, upcoming major maintenance. No amounts are
// suggested: we have found no statistically supported renovation premium in
// Icelandic data (docs/VALUATION_MODEL.md), so every number here is the
// user's own and is shown apart from the data-based estimate.
import { useState } from "react";
import Link from "next/link";
import { RotateCcw } from "lucide-react";
import { numberIS } from "@/lib/format";
import { ASSUMPTIONS, parseMillions } from "@/lib/valuation-inputs";

export { parseMillions };

const millions = (n: number) => numberIS(n / 1e6, 1);

export function OwnAssumptions({
  central,
  propertyId,
  initial,
}: {
  central: number;
  propertyId?: string;
  // Saved on Mínar eignir and passed in the /verdmat URL (D40).
  initial?: Record<string, string>;
}) {
  const [values, setValues] = useState<Record<string, string>>(initial ?? {});
  const parsed = ASSUMPTIONS.map((a) => ({
    ...a,
    value: parseMillions(values[a.key] ?? ""),
  }));
  const invalid = parsed.filter((p) => p.value === "invalid");
  const used = parsed.filter(
    (p): p is typeof p & { value: number } =>
      typeof p.value === "number" && p.value !== 0,
  );
  const total = used.reduce((n, p) => n + p.value, 0);
  return (
    <section
      className="own-assumptions panel"
      aria-labelledby="own-assumptions-title"
      data-testid="own-assumptions"
    >
      <h3 id="own-assumptions-title">Þínar forsendur um ástand</h3>
      <p className="micro">
        Gögnin segja ekkert um ástand eignarinnar, svo matið hér að ofan gerir
        ráð fyrir dæmigerðu ástandi sambærilegra eigna. Við höfum ekki fundið
        tölfræðilega studda verðleiðréttingu fyrir endurbætur og gefum því engar
        tölur fyrirfram. Sláðu inn þína eigin áætlun í milljónum króna: jákvæða
        tölu fyrir það sem hækkar verðið, neikvæða (t.d. −3) fyrir það sem
        lækkar það.
      </p>
      <div className="own-assumptions-grid">
        {parsed.map((a) => (
          <label key={a.key}>
            {a.label} (m.kr.)
            <input
              inputMode="decimal"
              value={values[a.key] ?? ""}
              placeholder="engin forsenda"
              aria-invalid={a.value === "invalid" || undefined}
              onChange={(e) =>
                setValues({ ...values, [a.key]: e.target.value })
              }
            />
          </label>
        ))}
      </div>
      {invalid.length > 0 && (
        <p className="notice" role="alert">
          Ógilt gildi í: {invalid.map((p) => p.label).join(", ")}. Notaðu
          milljónir króna, t.d. 2,5 eða −3.
        </p>
      )}
      <div aria-live="polite">
        {used.length > 0 && (
          <div className="before-after">
            <div>
              <span>Miðpunktur úr sölugögnum</span>
              <strong>{millions(central)} m.kr.</strong>
              <small>tölfræðilegt mat, óbreytt</small>
            </div>
            <div>
              <span>Með þínum forsendum</span>
              <strong>{millions(central + total)} m.kr.</strong>
              <small>
                {used
                  .map(
                    (p) =>
                      `${p.label} ${p.value > 0 ? "+" : "−"}${millions(Math.abs(p.value))}`,
                  )
                  .join(" · ")}
              </small>
            </div>
          </div>
        )}
      </div>
      <p className="micro">
        Þetta er þín sviðsmynd, ekki mat okkar. Gættu þess að telja viðhald ekki
        tvisvar: ef þú dregur væntanlegt viðhald frá hér skaltu ekki líka draga
        það frá í kostnaðarsamanburði.{" "}
        <Link
          href={
            propertyId
              ? `/vidhald?fastnum=${encodeURIComponent(propertyId)}`
              : "/vidhald"
          }
        >
          Áætla viðhaldsskuld →
        </Link>
      </p>
      {Object.values(values).some(Boolean) && (
        <button
          type="button"
          className="text-button"
          onClick={() => setValues({})}
        >
          <RotateCcw size={14} /> Hreinsa forsendur
        </button>
      )}
    </section>
  );
}
