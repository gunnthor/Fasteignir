import Link from "next/link";
import styles from "@/components/admin.module.css";
import { dateTime, duration, STATUS_LABEL } from "@/lib/admin/format";
import { runEvents, runs } from "@/lib/admin/queries";
import { num } from "@/lib/format";
import { requireAdmin } from "@/lib/auth/session";

type Props = { searchParams: Promise<{ verk?: string; keyrsla?: string }> };

export default async function RunsPage({ searchParams }: Props) {
  await requireAdmin();
  const sp = await searchParams;
  const job = sp.verk?.slice(0, 80) || null;
  const runId = Number(sp.keyrsla);
  const [list, events] = await Promise.all([
    runs(job),
    Number.isInteger(runId) && runId > 0
      ? runEvents(runId)
      : Promise.resolve(null),
  ]);
  return (
    <>
      <h1>Keyrslusaga{job ? `: ${job}` : ""}</h1>
      {job && (
        <p>
          <Link href="/kerfisstjorn/keyrslur">Sýna öll verk</Link>
        </p>
      )}
      {events && (
        <section
          className={styles.card}
          aria-label={`Atburðir keyrslu ${runId}`}
        >
          <h2>Atburðir keyrslu {runId}</h2>
          {events.length === 0 ? (
            <p>Engir atburðir skráðir.</p>
          ) : (
            <div className={styles.scroll}>
              <table className={styles.table}>
                <tbody>
                  {events.map((e, i) => (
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
        <table className={styles.table}>
          <thead>
            <tr>
              <th>#</th>
              <th>Verk</th>
              <th>Kveikja</th>
              <th>Hófst</th>
              <th className="num">Tími</th>
              <th>Staða</th>
              <th className="num">Lesið</th>
              <th className="num">Nýtt</th>
              <th className="num">Breytt</th>
              <th className="num">Óbreytt</th>
              <th className="num">Fjarlægt</th>
              <th className="num">Hafnað</th>
              <th className="num">Ótengt</th>
            </tr>
          </thead>
          <tbody>
            {list.map((r) => (
              <tr key={r.run_id}>
                <td>
                  <Link
                    href={`/kerfisstjorn/keyrslur?${job ? `verk=${encodeURIComponent(job)}&` : ""}keyrsla=${r.run_id}`}
                  >
                    {r.run_id}
                  </Link>
                </td>
                <td className={styles.mono}>
                  {r.job_name}
                  {r.dry_run ? " (prufa)" : ""}
                  {r.attempt > 1 ? ` (tilraun ${r.attempt})` : ""}
                </td>
                <td>{r.trigger}</td>
                <td>{dateTime(r.started_at)}</td>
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
                {[
                  r.extracted,
                  r.inserted,
                  r.updated,
                  r.unchanged,
                  r.removed,
                  r.rejected,
                  r.unmatched,
                ].map((n, i) => (
                  <td key={i} className="num">
                    {num(n)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
