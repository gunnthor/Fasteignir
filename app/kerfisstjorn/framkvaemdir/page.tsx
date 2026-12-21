// Framkvæmdasaga: review renovation claims (MASTER_PROMPT §11 manual
// correction and verification; D29). Website entries wait here until an
// administrator verifies them; conflicting evidence is listed, never merged.
import Link from "next/link";
import styles from "@/components/admin.module.css";
import { dateTime } from "@/lib/admin/format";
import {
  ADMIN_SOURCES,
  claimCounts,
  claimLabel,
  claimQueue,
  conflicts,
  REVIEW_STATUS,
  type ClaimRow,
} from "@/lib/app/renovations";
import { requireAdmin } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";
import { num } from "@/lib/format";
import { ACTION, COMPONENT, SCOPE } from "@/lib/listing-renovations";
import { reviewRenovationAction } from "../actions";
import { ClaimForm, type ClaimDefaults } from "./claim-form";

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};
const PAGE = 50;
const SOURCE_KIND: Record<string, string> = {
  listing: "Auglýsing",
  user: "Notandi",
  manual: "Handskráð",
  permit: "Byggingarleyfi",
  inspection: "Ástandsskýrsla",
  historical: "Söguleg heimild",
};
const STAGES = {
  completed: "Lokið",
  underway: "Í vinnslu",
  planned: "Fyrirhugað",
  required: "Nauðsynlegt",
  recommended: "Mælt með",
  negated: "Aldrei gert (upprunalegt)",
};
const one = (v: string | string[] | undefined) =>
  (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

function Review({ row }: { row: ClaimRow }) {
  return (
    <form
      action={reviewRenovationAction}
      className={`${styles.inline} ${styles.wrap}`}
    >
      <input type="hidden" name="id" value={row.renovation_id} />
      <input
        name="note"
        className={styles.note}
        maxLength={300}
        placeholder="athugasemd"
        aria-label={`Athugasemd við færslu ${row.renovation_id}`}
      />
      {(["verified", "rejected", "conflicting", "unverified"] as const)
        .filter((s) => s !== row.verification_status)
        .map((s) => (
          <button key={s} className={styles.small} name="status" value={s}>
            {s === "verified"
              ? "Staðfesta"
              : s === "rejected"
                ? "Hafna"
                : s === "conflicting"
                  ? "Ósamræmi"
                  : "Aftur í bið"}
          </button>
        ))}
    </form>
  );
}

export default async function RenovationReviewPage({ searchParams }: Props) {
  await requireAdmin();
  const p = await searchParams;
  const status = Object.hasOwn(REVIEW_STATUS, one(p.stada))
    ? one(p.stada)
    : one(p.stada) === "all"
      ? "all"
      : "unverified";
  const source = Object.hasOwn(SOURCE_KIND, one(p.heimild))
    ? one(p.heimild)
    : "all";
  const offset = Math.max(0, Math.floor(Number(one(p.fra)) || 0));
  const db = getPool();
  const [rows, counts, conflicting] = await Promise.all([
    claimQueue(db, { status, source, limit: PAGE, offset }),
    claimCounts(db),
    conflicts(db),
  ]);
  const total = (f: (c: (typeof counts)[number]) => boolean) =>
    counts.filter(f).reduce((s, c) => s + c.n, 0);
  const link = (change: Record<string, string>) => {
    const q = new URLSearchParams({
      ...(status !== "unverified" ? { stada: status } : {}),
      ...(source !== "all" ? { heimild: source } : {}),
      ...change,
    });
    return `/kerfisstjorn/framkvaemdir${q.size ? `?${q}` : ""}`;
  };
  // "Leiðrétta" pre-fills the form from the claim being corrected.
  const correcting = Number(one(p.leidretta));
  const base =
    Number.isInteger(correcting) && correcting > 0
      ? (
          await claimQueue(db, {
            status: "all",
            source: "all",
            limit: 1,
            id: correcting,
          })
        )[0]
      : undefined;
  const defaults: ClaimDefaults = base
    ? {
        fastnum: base.fastnum ?? "",
        component: base.component,
        action: base.action,
        stage: Object.hasOwn(STAGES, base.stage) ? base.stage : "completed",
        extent: base.extent,
        scope: base.scope === "unknown" ? "building" : base.scope,
        yearFrom: base.year_from ? String(base.year_from) : "",
        yearTo: base.year_to ? String(base.year_to) : "",
        supersedes: base.renovation_id,
      }
    : {
        fastnum: /^\d{7}$/u.test(one(p.eign)) ? one(p.eign) : "",
        component: "",
        action: "replacement",
        stage: "completed",
        extent: "full",
        scope: "building",
        yearFrom: "",
        yearTo: "",
        supersedes: null,
      };
  return (
    <>
      <h1>Framkvæmdasaga</h1>
      <p>
        Framkvæmdir sem fundust í auglýsingum eða notendur skráðu. Færslur
        notenda nýtast í leit, viðhaldsáætlun og tilkynningum aðeins eftir
        staðfestingu. Ekkert er yfirskrifað: leiðrétting er ný færsla og sú
        gamla geymist sem hafnað. Tilvitnanir eru aðeins sýndar hér.
      </p>
      <div className={styles.tiles}>
        {(
          [
            [
              "Bíða staðfestingar",
              total(
                (c) => c.status === "unverified" && c.source_kind === "user",
              ),
            ],
            ["Óstaðfestar alls", total((c) => c.status === "unverified")],
            ["Staðfestar", total((c) => c.status === "verified")],
            ["Ósamræmi", total((c) => c.status === "conflicting")],
            ["Hafnað", total((c) => c.status === "rejected")],
            ["Úr auglýsingum", total((c) => c.source_kind === "listing")],
          ] as [string, number][]
        ).map(([label, n]) => (
          <div key={label} className={styles.tile}>
            <strong>{num(n)}</strong>
            <span>{label}</span>
          </div>
        ))}
      </div>

      <h2>Misvísandi upplýsingar</h2>
      {conflicting.length === 0 ? (
        <p className="micro">
          Engar misvísandi færslur meðal gildra upplýsinga.
        </p>
      ) : (
        <ul data-testid="renovation-conflicts">
          {conflicting.map((c) => (
            <li key={`${c.target}|${c.component}`}>
              {c.fastnum ? (
                <Link href={`/eign/${c.fastnum}`} className={styles.mono}>
                  {c.fastnum}
                </Link>
              ) : (
                <span className={styles.mono}>{c.target}</span>
              )}{" "}
              ·{" "}
              {COMPONENT[c.component as keyof typeof COMPONENT] ?? c.component}{" "}
              ·{" "}
              {c.denied
                ? "verk sagt unnið en neitað síðar"
                : "sama verk dagsett á mismunandi árum"}{" "}
              · færslur{" "}
              {c.ids.map((id, i) => (
                <span key={id}>
                  {i > 0 && ", "}
                  <Link href={link({ stada: "all", leidretta: String(id) })}>
                    #{id}
                  </Link>
                </span>
              ))}
            </li>
          ))}
        </ul>
      )}

      <h2>Færslur</h2>
      <nav className={styles.filters} aria-label="Staða">
        {[...Object.entries(REVIEW_STATUS), ["all", "Allar"]].map(([k, v]) => (
          <Link
            key={k}
            href={link({ stada: k })}
            aria-current={status === k ? "true" : undefined}
          >
            {v}
          </Link>
        ))}
      </nav>
      <nav className={styles.filters} aria-label="Heimild">
        {[["all", "Allar heimildir"], ...Object.entries(SOURCE_KIND)].map(
          ([k, v]) => (
            <Link
              key={k}
              href={link({ heimild: k })}
              aria-current={source === k ? "true" : undefined}
            >
              {v}
            </Link>
          ),
        )}
      </nav>
      {rows.length === 0 ? (
        <p className="notice">Engin færsla í þessum flokki.</p>
      ) : (
        <div className={styles.scroll}>
          <table className={styles.table} data-testid="renovation-queue">
            <thead>
              <tr>
                <th>#</th>
                <th>Eign</th>
                <th>Framkvæmd</th>
                <th>Heimild</th>
                <th>Tilvitnun</th>
                <th>Skráð</th>
                <th>Staða</th>
                <th>Aðgerðir</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.renovation_id}>
                  <td className={styles.mono}>{r.renovation_id}</td>
                  <td>
                    {r.fastnum ? (
                      <Link href={`/eign/${r.fastnum}`}>
                        {r.address ?? r.fastnum}
                      </Link>
                    ) : (
                      (r.address ?? "—")
                    )}
                  </td>
                  <td>
                    {claimLabel({
                      ...r,
                      from: r.year_from,
                      to: r.year_to,
                    })}
                    <br />
                    <small>vissa {r.confidence}</small>
                  </td>
                  <td>
                    {r.source_label ??
                      SOURCE_KIND[r.source_kind] ??
                      r.source_kind}
                    {r.submitted_email && (
                      <>
                        <br />
                        <small>{r.submitted_email}</small>
                      </>
                    )}
                    {r.published_at && (
                      <>
                        <br />
                        <small>dags. {r.published_at.slice(0, 10)}</small>
                      </>
                    )}
                  </td>
                  <td>{r.evidence ? <small>„{r.evidence}“</small> : "—"}</td>
                  <td>{dateTime(r.discovered_at)}</td>
                  <td>
                    <span
                      className={`${styles.status} ${
                        r.verification_status === "verified"
                          ? styles.ok
                          : r.verification_status === "rejected"
                            ? styles.bad
                            : r.verification_status === "conflicting"
                              ? styles.warn
                              : ""
                      }`}
                    >
                      {REVIEW_STATUS[r.verification_status]}
                    </span>
                    {r.supersedes && (
                      <>
                        <br />
                        <small>leiðréttir #{r.supersedes}</small>
                      </>
                    )}
                    {r.review_note && (
                      <>
                        <br />
                        <small>{r.review_note}</small>
                      </>
                    )}
                  </td>
                  <td>
                    <Review row={r} />
                    <Link href={link({ leidretta: String(r.renovation_id) })}>
                      Leiðrétta
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p>
        {offset > 0 && (
          <Link href={link({ fra: String(Math.max(0, offset - PAGE)) })}>
            ← Fyrri
          </Link>
        )}{" "}
        {rows.length === PAGE && (
          <Link href={link({ fra: String(offset + PAGE) })}>Næstu →</Link>
        )}
      </p>

      <h2 id="skra">
        {defaults.supersedes !== null
          ? `Leiðrétta færslu #${defaults.supersedes}`
          : "Skrá framkvæmd úr gögnum"}
      </h2>
      <p className="micro">
        Til dæmis úr byggingarleyfi, ástandsskýrslu eða teikningasafni. Færslan
        er staðfest um leið og hún er skráð.
      </p>
      <ClaimForm
        defaults={defaults}
        sources={ADMIN_SOURCES}
        components={COMPONENT}
        actions={ACTION}
        stages={STAGES}
        scopes={SCOPE}
      />
    </>
  );
}
