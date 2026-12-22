// Keyrslusaga (§21 "ETL execution history"): runs filterable by job, status
// and source, sortable by time and counts, with a drill-down to one run's
// parameters, summary, error, events, reconciliation and rejections.
import Link from "next/link";
import styles from "@/components/admin.module.css";
import { dateTime, duration, STATUS_LABEL } from "@/lib/admin/format";
import {
  RUN_SORTS,
  runDetail,
  runFilterValues,
  runs,
  type RunSort,
} from "@/lib/admin/queries";
import { num } from "@/lib/format";
import { requireAdmin } from "@/lib/auth/session";
import { ReconciliationTable } from "../reconciliation-table";

type Props = {
  searchParams: Promise<{
    verk?: string;
    keyrsla?: string;
    stada?: string;
    lind?: string;
    rada?: string;
  }>;
};

const COLUMNS: [string, string, RunSort | null][] = [
  ["Lesið", "extracted", "lesid"],
  ["Nýtt", "inserted", "nytt"],
  ["Breytt", "updated", "breytt"],
  ["Óbreytt", "unchanged", null],
  ["Fjarlægt", "removed", null],
  ["Hafnað", "rejected", "hafnad"],
  ["Ótengt", "unmatched", "otengt"],
];

export default async function RunsPage({ searchParams }: Props) {
  await requireAdmin();
  const sp = await searchParams;
  const values = await runFilterValues();
  // Only known values are used: anything else means "all".
  const job = values.jobs.includes(sp.verk ?? "") ? sp.verk! : null;
  const status = values.statuses.includes(sp.stada ?? "") ? sp.stada! : null;
  const source = values.sources.some((x) => x.code === sp.lind)
    ? sp.lind!
    : null;
  const sort: RunSort =
    sp.rada && Object.hasOwn(RUN_SORTS, sp.rada)
      ? (sp.rada as RunSort)
      : "hofst";
  const runId = Number(sp.keyrsla);
  const [list, detail] = await Promise.all([
    runs({ job, status, source, sort }),
    Number.isInteger(runId) && runId > 0 ? runDetail(runId) : null,
  ]);
  const link = (change: Record<string, string | null>) => {
    const p = new URLSearchParams();
    const all = {
      verk: job,
      stada: status,
      lind: source,
      rada: sort === "hofst" ? null : sort,
      ...change,
    };
    for (const [k, v] of Object.entries(all)) if (v) p.set(k, v);
    const q = p.toString();
    return `/kerfisstjorn/keyrslur${q ? `?${q}` : ""}`;
  };
  return (
    <>
      <h1>Keyrslusaga{job ? `: ${job}` : ""}</h1>
      <form className={styles.form} method="get" data-testid="run-filters">
        <label>
          Verk
          <select name="verk" defaultValue={job ?? ""}>
            <option value="">Öll verk</option>
            {values.jobs.map((j) => (
              <option key={j} value={j}>
                {j}
              </option>
            ))}
          </select>
        </label>
        <label>
          Staða
          <select name="stada" defaultValue={status ?? ""}>
            <option value="">Allar</option>
            {values.statuses.map((x) => (
              <option key={x} value={x}>
                {STATUS_LABEL[x] ?? x}
              </option>
            ))}
          </select>
        </label>
        <label>
          Gagnalind
          <select name="lind" defaultValue={source ?? ""}>
            <option value="">Allar</option>
            {values.sources.map((x) => (
              <option key={x.code} value={x.code}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        {sort !== "hofst" && <input type="hidden" name="rada" value={sort} />}
        <button className={styles.small}>Sía</button>
        {(job || status || source || sort !== "hofst") && (
          <Link href="/kerfisstjorn/keyrslur">Hreinsa</Link>
        )}
      </form>
      {detail === null && Number.isInteger(runId) && runId > 0 && (
        <p className={styles.error}>Keyrsla {runId} fannst ekki.</p>
      )}
      {detail && (
        <section
          className={styles.card}
          aria-label={`Keyrsla ${runId}`}
          data-testid="run-detail"
        >
          <h2>
            Keyrsla {runId}: {detail.run.job_name}{" "}
            <span
              className={`${styles.status} ${detail.run.status === "succeeded" ? styles.ok : detail.run.status === "failed" ? styles.bad : styles.warn}`}
            >
              {STATUS_LABEL[detail.run.status] ?? detail.run.status}
            </span>
          </h2>
          <dl className={styles.facts}>
            <dt>Hófst</dt>
            <dd>{dateTime(detail.run.started_at)}</dd>
            <dt>Lauk</dt>
            <dd>{dateTime(detail.run.finished_at)}</dd>
            <dt>Tími</dt>
            <dd>{duration(detail.run.duration_ms)}</dd>
            <dt>Kveikja</dt>
            <dd>
              {detail.run.trigger}
              {detail.run.dry_run ? " (prufukeyrsla)" : ""}
              {detail.run.attempt > 1
                ? ` · tilraun ${detail.run.attempt}${detail.run.retry_of ? ` (endurtekur #${detail.run.retry_of})` : ""}`
                : ""}
            </dd>
            {detail.run.batch_id && (
              <>
                <dt>Innlestur</dt>
                <dd>
                  <Link
                    href={`/kerfisstjorn/innlestrar?lota=${detail.run.batch_id}`}
                  >
                    Lota {detail.run.batch_id}
                  </Link>
                </dd>
              </>
            )}
            {(detail.run.watermark_before || detail.run.watermark_after) && (
              <>
                <dt>Vatnsmerki</dt>
                <dd className={styles.mono}>
                  {detail.run.watermark_before ?? "—"} →{" "}
                  {detail.run.watermark_after ?? "—"}
                </dd>
              </>
            )}
            <dt>Vél</dt>
            <dd className={styles.mono}>{detail.run.host ?? "—"}</dd>
          </dl>
          {detail.run.error_message && (
            <>
              <h3>Villa</h3>
              <p className={styles.error}>{detail.run.error_message}</p>
              {detail.run.error_detail && (
                <pre className={styles.pre}>
                  {detail.run.error_detail.slice(0, 4000)}
                </pre>
              )}
            </>
          )}
          {Object.keys(detail.run.params ?? {}).length > 0 && (
            <>
              <h3>Færibreytur</h3>
              <pre className={styles.pre}>
                {JSON.stringify(detail.run.params, null, 2)}
              </pre>
            </>
          )}
          {Object.keys(detail.run.summary ?? {}).length > 0 && (
            <>
              <h3>Samantekt</h3>
              <pre className={styles.pre} data-testid="run-summary">
                {JSON.stringify(detail.run.summary, null, 2).slice(0, 6000)}
              </pre>
            </>
          )}
          {detail.checks.length > 0 && (
            <>
              <h3>Afstemmingar</h3>
              <ReconciliationTable rows={detail.checks} />
            </>
          )}
          {detail.reasons.length > 0 && (
            <>
              <h3>Höfnunarástæður</h3>
              <ul>
                {detail.reasons.map((r) => (
                  <li key={r.reason}>
                    {r.reason}: {num(r.n)}
                  </li>
                ))}
              </ul>
            </>
          )}
          <h3>Atburðir</h3>
          {detail.events.length === 0 ? (
            <p>Engir atburðir skráðir.</p>
          ) : (
            <div className={styles.scroll}>
              <table className={styles.table}>
                <tbody>
                  {detail.events.map((e, i) => (
                    <tr key={i}>
                      <td>{dateTime(e.at)}</td>
                      <td>{e.level}</td>
                      <td>{e.message}</td>
                      <td className={styles.mono}>
                        {e.detail ? JSON.stringify(e.detail).slice(0, 400) : ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      <div className={styles.scroll}>
        <table className={styles.table} data-testid="runs">
          <thead>
            <tr>
              <th>#</th>
              <th>Verk</th>
              <th>Gagnalind</th>
              <th>Kveikja</th>
              <th aria-sort={sort === "hofst" ? "descending" : undefined}>
                <SortLink active={sort === "hofst"} href={link({ rada: null })}>
                  Hófst
                </SortLink>
              </th>
              <th>Lauk</th>
              <th
                className="num"
                aria-sort={sort === "timi" ? "descending" : undefined}
              >
                <SortLink
                  active={sort === "timi"}
                  href={link({ rada: "timi" })}
                >
                  Tími
                </SortLink>
              </th>
              <th>Staða</th>
              {COLUMNS.map(([label, , key]) => (
                <th
                  key={label}
                  className="num"
                  aria-sort={key && sort === key ? "descending" : undefined}
                >
                  {key ? (
                    <SortLink active={sort === key} href={link({ rada: key })}>
                      {label}
                    </SortLink>
                  ) : (
                    label
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {list.map((r) => (
              <tr key={r.run_id}>
                <td>
                  <Link href={link({ keyrsla: String(r.run_id) })}>
                    {r.run_id}
                  </Link>
                </td>
                <td className={styles.mono}>
                  <Link href={link({ verk: r.job_name })}>{r.job_name}</Link>
                  {r.dry_run ? " (prufa)" : ""}
                  {r.attempt > 1 ? ` (tilraun ${r.attempt})` : ""}
                </td>
                <td className={styles.mono}>{r.source_code ?? "—"}</td>
                <td>{r.trigger}</td>
                <td>{dateTime(r.started_at)}</td>
                <td>{dateTime(r.finished_at)}</td>
                <td className="num">{duration(r.duration_ms)}</td>
                <td>
                  <span
                    className={`${styles.status} ${r.status === "succeeded" ? styles.ok : r.status === "failed" ? styles.bad : styles.warn}`}
                  >
                    {STATUS_LABEL[r.status] ?? r.status}
                  </span>
                  {r.error_message && (
                    <div className={styles.error}>{r.error_message}</div>
                  )}
                </td>
                {COLUMNS.map(([label, field]) => (
                  <td key={label} className="num">
                    {num(r[field as keyof typeof r] as number)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        Sýndar eru {num(list.length)} nýjustu keyrslur sem passa við síuna (mest
        100).
      </p>
    </>
  );
}

function SortLink({
  active,
  href,
  children,
}: {
  active: boolean;
  href: string;
  children: React.ReactNode;
}) {
  return active ? (
    <span>{children} ↓</span>
  ) : (
    <Link href={href}>{children}</Link>
  );
}
