import Link from "next/link";
import styles from "@/components/admin.module.css";
import { reviewQueue } from "@/lib/admin/queries";
import { num, sqm } from "@/lib/format";
import { reviewListing } from "../actions";
import { requireAdmin } from "@/lib/auth/session";

type Props = { searchParams: Promise<{ fra?: string }> };
const METHOD: Record<string, string> = {
  address_area: "Heimilisfang og stærð",
  address_single_unit: "Eina eignin á staðfangi",
  address_only: "Heimilisfang",
  address_unit_code: "Merking íbúðar",
  coordinates: "Hnit",
  none: "Ekkert",
};

export default async function ReviewPage({ searchParams }: Props) {
  await requireAdmin();
  const offset = Math.max(0, Number((await searchParams).fra) || 0);
  const rows = await reviewQueue(40, offset);
  return (
    <>
      <h1>Ótengdar færslur</h1>
      <p>
        Auglýsingar sem ekki tókst að tengja örugglega við eign. Ekkert er
        sameinað sjálfkrafa undir 80% vissu; hér velur þú rétta eign eða hafnar
        öllum tillögum.
      </p>
      {rows.length === 0 && (
        <p className="notice">Engin færsla bíður yfirferðar.</p>
      )}
      {rows.map((r) => (
        <article key={r.listing_id} className={styles.card}>
          <strong>{r.address_text}</strong>
          {r.unit_designation ? ` · merking ${r.unit_designation}` : ""} ·{" "}
          {sqm(r.area_m2)} ·{" "}
          {r.current_price ? `${num(r.current_price)} kr.` : "verð ekki gefið"}
          {r.url && (
            <>
              {" "}
              ·{" "}
              <a href={r.url} rel="noreferrer nofollow" target="_blank">
                auglýsing
              </a>
            </>
          )}
          <br />
          <small>
            {METHOD[r.match_method ?? "none"] ?? r.match_method} · vissa{" "}
            {num(Math.round((r.match_confidence ?? 0) * 100))}%
          </small>
          <div className={styles.candidates}>
            {r.candidates.map((c) => (
              <form
                key={c.candidate_id}
                action={reviewListing}
                className={styles.inline}
              >
                <input type="hidden" name="listing" value={r.listing_id} />
                <input type="hidden" name="candidate" value={c.candidate_id} />
                <button className={styles.small} name="decision" value="accept">
                  Tengja
                </button>
                <span>
                  {c.target_type === "property_unit" ? (
                    <>
                      Eign{" "}
                      <Link
                        href={`/eign/${c.target_key}`}
                        className={styles.mono}
                      >
                        {c.target_key}
                      </Link>{" "}
                      · {c.address ?? "—"} · rými{" "}
                      <span className={styles.mono}>{c.fepilog ?? "—"}</span> ·{" "}
                      {sqm(c.area)}
                    </>
                  ) : (
                    <>
                      Staðfang {c.address ?? c.target_key} (aðeins hús, ekki
                      íbúð)
                    </>
                  )}
                  {c.reason ? ` · ${c.reason}` : ""}
                </span>
              </form>
            ))}
            <form action={reviewListing} className={styles.inline}>
              <input type="hidden" name="listing" value={r.listing_id} />
              <button className={styles.small} name="decision" value="reject">
                Hafna öllum tillögum
              </button>
            </form>
          </div>
        </article>
      ))}
      <p>
        {offset > 0 && (
          <Link href={`/kerfisstjorn/yfirferd?fra=${Math.max(0, offset - 40)}`}>
            ← Fyrri
          </Link>
        )}{" "}
        {rows.length === 40 && (
          <Link href={`/kerfisstjorn/yfirferd?fra=${offset + 40}`}>
            Næstu →
          </Link>
        )}
      </p>
    </>
  );
}
