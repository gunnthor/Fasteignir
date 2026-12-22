// Innlestrar (§21): every import batch (one downloaded file or one listings
// fetch) with its source, times, size, rows, status, rejections and failed
// reconciliations, and a drill-down to one batch: where it came from, its
// checksum and archive, reconciliation results and rejected records.
import Link from "next/link";
import styles from "@/components/admin.module.css";
import { dateTime, duration, STATUS_LABEL } from "@/lib/admin/format";
import { batchDetail, batches, batchSources } from "@/lib/admin/queries";
import { num, numberIS } from "@/lib/format";
import { requireAdmin } from "@/lib/auth/session";
import { ReconciliationTable } from "../reconciliation-table";

type Props = {
  searchParams: Promise<{ lind?: string; stada?: string; lota?: string }>;
};

const BATCH_STATUS: Record<string, string> = {
  loaded: "Hlaðið",
  loading: "Í hleðslu",
  failed: "Mistókst",
};
const size = (b: number | null) =>
  b == null
    ? "—"
    : b < 1024 * 1024
      ? `${numberIS(b / 1024, 0)} kB`
      : `${numberIS(b / 1024 / 1024, 1)} MB`;

export default async function BatchesPage({ searchParams }: Props) {
  await requireAdmin();
  const sp = await searchParams;
  const sources = await batchSources();
  const source = sources.some((x) => x.code === sp.lind) ? sp.lind! : null;
  const status = sp.stada && sp.stada in BATCH_STATUS ? sp.stada : null;
  const batchId = Number(sp.lota);
  const [list, detail] = await Promise.all([
    batches({ source, status }),
    Number.isInteger(batchId) && batchId > 0 ? batchDetail(batchId) : null,
  ]);
  const href = (change: Record<string, string | null>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({
      lind: source,
      stada: status,
      ...change,
    }))
      if (v) p.set(k, v);
    const q = p.toString();
    return `/kerfisstjorn/innlestrar${q ? `?${q}` : ""}`;
  };
  return (
    <>
      <h1>Innlestrar</h1>
      <p>
        Hver lota er ein sótt skrá eða ein sókn auglýsinga. Sama skrá er aldrei
        hlaðin tvisvar (sama gátsumma), svo óbreytt skrá býr ekki til nýja lotu;
        þá sést aðeins keyrslan í{" "}
        <Link href="/kerfisstjorn/keyrslur">Keyrslusögu</Link>.
      </p>
      <nav className={styles.filters} aria-label="Gagnalind">
        <Link href={href({ lind: null })} aria-current={!source}>
          Allar lindir
        </Link>
        {sources.map((x) => (
          <Link
            key={x.code}
            href={href({ lind: x.code })}
            aria-current={source === x.code}
          >
            {x.name} ({num(x.n)})
          </Link>
        ))}
      </nav>
      <nav className={styles.filters} aria-label="Staða">
        <Link href={href({ stada: null })} aria-current={!status}>
          Allar stöður
        </Link>
        {Object.entries(BATCH_STATUS).map(([k, label]) => (
          <Link key={k} href={href({ stada: k })} aria-current={status === k}>
            {label}
          </Link>
        ))}
      </nav>
      {detail === null && Number.isInteger(batchId) && batchId > 0 && (
        <p className={styles.error}>Lota {batchId} fannst ekki.</p>
      )}
      {detail && (
        <section
          className={styles.card}
          aria-label={`Lota ${batchId}`}
          data-testid="batch-detail"
        >
          <h2>
            Lota {batchId}: {detail.batch.source_name}{" "}
            <span
              className={`${styles.status} ${detail.batch.status === "loaded" ? styles.ok : detail.batch.status === "failed" ? styles.bad : styles.warn}`}
            >
              {BATCH_STATUS[detail.batch.status] ?? detail.batch.status}
            </span>
          </h2>
          <dl className={styles.facts}>
            <dt>Sótt</dt>
            <dd>{dateTime(detail.batch.retrieved_at)}</dd>
            <dt>Hleðslu lauk</dt>
            <dd>
              {dateTime(detail.batch.completed_at)}
              {detail.batch.load_ms != null &&
                ` (${duration(detail.batch.load_ms)})`}
            </dd>
            <dt>Breytt hjá lind</dt>
            <dd>{dateTime(detail.batch.source_last_modified)}</dd>
            <dt>Slóð</dt>
            <dd className={styles.mono}>{detail.batch.source_url ?? "—"}</dd>
            <dt>ETag</dt>
            <dd className={styles.mono}>{detail.batch.source_etag ?? "—"}</dd>
            <dt>SHA-256</dt>
            <dd className={styles.mono}>{detail.batch.content_sha256}</dd>
            <dt>Stærð</dt>
            <dd>
              {size(detail.batch.bytes)} · {num(detail.batch.row_count)} línur
            </dd>
            <dt>Afrit</dt>
            <dd className={styles.mono}>{detail.batch.archive_path ?? "—"}</dd>
            <dt>Keyrsla</dt>
            <dd>
              {detail.batch.run_id ? (
                <Link
                  href={`/kerfisstjorn/keyrslur?keyrsla=${detail.batch.run_id}`}
                >
                  #{detail.batch.run_id}
                </Link>
              ) : (
                "—"
              )}
            </dd>
          </dl>
          <h3>Afstemmingar</h3>
          {detail.checks.length === 0 ? (
            <p>Engar afstemmingar skráðar fyrir lotuna.</p>
          ) : (
            <ReconciliationTable rows={detail.checks} />
          )}
          <h3>Hafnaðar færslur ({num(detail.batch.rejected)})</h3>
          {detail.reasons.length === 0 ? (
            <p>Engri færslu var hafnað.</p>
          ) : (
            <>
              <ul>
                {detail.reasons.map((r) => (
                  <li key={r.reason}>
                    {r.reason}: {num(r.n)}
                  </li>
                ))}
              </ul>
              <div className={styles.scroll}>
                <table className={styles.table} data-testid="batch-rejections">
                  <thead>
                    <tr>
                      <th>Lykill</th>
                      <th>Ástæður</th>
                      <th>Staða</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.samples.map((r, i) => (
                      <tr key={i}>
                        <td className={styles.mono}>{r.record_key ?? "—"}</td>
                        <td>{r.reasons.join(", ")}</td>
                        <td>{r.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p>
                Fyrstu {num(detail.samples.length)} sýndar. Allar opnar hafnanir
                eftir lindum eru í{" "}
                <Link href="/kerfisstjorn/gagnalindir">Gagnalindum</Link>.
              </p>
            </>
          )}
        </section>
      )}
      {list.length === 0 ? (
        <p>Engar lotur.</p>
      ) : (
        <div className={styles.scroll}>
          <table className={styles.table} data-testid="batches">
            <thead>
              <tr>
                <th>Lota</th>
                <th>Gagnalind</th>
                <th>Sótt</th>
                <th className="num">Tími</th>
                <th>Staða</th>
                <th className="num">Línur</th>
                <th className="num">Stærð</th>
                <th className="num">Hafnað</th>
                <th>Afstemming</th>
                <th>Keyrsla</th>
              </tr>
            </thead>
            <tbody>
              {list.map((b) => (
                <tr key={b.batch_id}>
                  <td>
                    <Link href={href({ lota: String(b.batch_id) })}>
                      {b.batch_id}
                    </Link>
                  </td>
                  <td>{b.source_name}</td>
                  <td>{dateTime(b.retrieved_at)}</td>
                  <td className="num">{duration(b.load_ms)}</td>
                  <td>
                    <span
                      className={`${styles.status} ${b.status === "loaded" ? styles.ok : b.status === "failed" ? styles.bad : styles.warn}`}
                    >
                      {BATCH_STATUS[b.status] ??
                        STATUS_LABEL[b.status] ??
                        b.status}
                    </span>
                  </td>
                  <td className="num">{num(b.row_count)}</td>
                  <td className="num">{size(b.bytes)}</td>
                  <td className="num">{num(b.rejected)}</td>
                  <td>
                    {b.reconciliation_failed > 0 ? (
                      <span className={`${styles.status} ${styles.bad}`}>
                        {num(b.reconciliation_failed)} stemma ekki
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>
                    {b.run_id ? (
                      <Link href={`/kerfisstjorn/keyrslur?keyrsla=${b.run_id}`}>
                        #{b.run_id}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
