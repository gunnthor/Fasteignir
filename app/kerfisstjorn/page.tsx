import Link from "next/link";
import styles from "@/components/admin.module.css";
import {
  CLASSIFICATION_LABEL,
  dateTime,
  duration,
  FREQUENCY_LABEL,
  STATUS_LABEL,
} from "@/lib/admin/format";
import { counts, jobs, reconciliation, sources } from "@/lib/admin/queries";
import { date, num, numberIS } from "@/lib/format";
import { requireAdmin } from "@/lib/auth/session";
import { requestJob, setJobEnabled } from "./actions";

const statusClass = (s: string | null) =>
  s === "succeeded"
    ? styles.ok
    : s === "failed"
      ? styles.bad
      : s
        ? styles.warn
        : "";

export default async function AdminOverview() {
  await requireAdmin();
  const [c, srcs, js, rec] = await Promise.all([
    counts(),
    sources(),
    jobs(),
    reconciliation(),
  ]);
  const tiles: [string, number, string?][] = [
    ["Staðföng", c.addresses],
    ["Byggingar", c.buildings],
    ["Fasteignir (fastanúmer)", c.units],
    ["Kaupsamningar", c.transactions],
    ["Virkar auglýsingar", c.active_listings],
    ["Eignir í auglýsingum", c.active_properties],
    ["Bíða yfirferðar", c.listings_for_review, "/kerfisstjorn/yfirferd"],
    ["Ótengdar auglýsingar", c.listings_unmatched],
    ["Opin gæðamál", c.open_issues, "/kerfisstjorn/gagnagaedi"],
    ["Hafnaðar færslur", c.open_rejections],
    ["Framkvæmdafærslur", c.renovation_events],
    ["Vísitölugildi", c.index_values],
    ["Notendur", c.users, "/kerfisstjorn/notendur"],
    ["Póstar í biðröð", c.outbox_pending, "/kerfisstjorn/tilkynningar"],
    ["Eldri auglýsingar", c.historical_listings],
    ["Tengdar eignir í auglýsingum", c.matched_properties],
    [
      "Misheppnaðar keyrslur (24 klst.)",
      c.failed_runs_24h,
      "/kerfisstjorn/keyrslur",
    ],
    ["Verk í biðröð", c.pending_requests],
  ];
  const failing = js.filter((j) => j.last_status === "failed");
  return (
    <>
      <h1>Yfirlit</h1>
      {failing.length > 0 && (
        <p className="notice" role="status">
          {failing.length === 1
            ? "Ein verkkeyrsla mistókst"
            : `${failing.length} verkkeyrslur mistókust`}{" "}
          síðast: {failing.map((j) => j.job_name).join(", ")}.
        </p>
      )}
      <div className={styles.tiles}>
        <div className={styles.tile}>
          <strong>{numberIS(c.database_bytes / 1024 ** 3, 2)} GB</strong>
          <span>Stærð gagnagrunns</span>
        </div>
        <div className={styles.tile}>
          <strong>{c.latest_contract ? date(c.latest_contract) : "—"}</strong>
          <span>Nýjasti kaupsamningur</span>
        </div>
        <div className={styles.tile}>
          <strong>
            {c.latest_listing_seen ? date(c.latest_listing_seen) : "—"}
          </strong>
          <span>
            Auglýsingar síðast sóttar
            {c.latest_listing_seen
              ? ` (${dateTime(c.latest_listing_seen).split(" kl. ")[1]})`
              : ""}
          </span>
        </div>
        {tiles.map(([label, value, href]) => (
          <div key={label} className={styles.tile}>
            <strong>{num(value)}</strong>
            <span>{href ? <Link href={href}>{label}</Link> : label}</span>
          </div>
        ))}
      </div>

      <h2>Verkkeyrslur</h2>
      <div className={styles.scroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Verk</th>
              <th>Tíðni</th>
              <th>Síðasta keyrsla</th>
              <th>Staða</th>
              <th className="num">Tími</th>
              <th>Síðast tókst</th>
              <th>Aðgerðir</th>
            </tr>
          </thead>
          <tbody>
            {js.map((j) => (
              <tr key={j.job_name}>
                <td>
                  <Link
                    href={`/kerfisstjorn/keyrslur?verk=${encodeURIComponent(j.job_name)}`}
                    className={styles.mono}
                  >
                    {j.job_name}
                  </Link>
                  <br />
                  <small>{j.description}</small>
                  {j.last_error && (
                    <div className={styles.error}>{j.last_error}</div>
                  )}
                </td>
                <td>
                  {FREQUENCY_LABEL[j.frequency] ?? j.frequency}
                  {j.enabled ? "" : " (óvirkt)"}
                </td>
                <td>{dateTime(j.last_started_at)}</td>
                <td>
                  {j.last_status && (
                    <span
                      className={`${styles.status} ${statusClass(j.last_status)}`}
                    >
                      {STATUS_LABEL[j.last_status] ?? j.last_status}
                    </span>
                  )}
                </td>
                <td className="num">{duration(j.last_duration_ms)}</td>
                <td>{dateTime(j.last_success_at)}</td>
                <td>
                  {j.pending_requests > 0 ? (
                    <span className={styles.status}>Í biðröð</span>
                  ) : (
                    <form action={requestJob} className={styles.inline}>
                      <input type="hidden" name="job" value={j.job_name} />
                      <button className={styles.small}>Keyra núna</button>
                      <button className={styles.small} name="dryRun" value="1">
                        Prufukeyrsla
                      </button>
                    </form>
                  )}{" "}
                  <form action={setJobEnabled} className={styles.inline}>
                    <input type="hidden" name="job" value={j.job_name} />
                    <button
                      className={styles.small}
                      name="enabled"
                      value={j.enabled ? "0" : "1"}
                    >
                      {j.enabled ? "Gera óvirkt" : "Virkja"}
                    </button>
                  </form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        <small>
          Beiðnir eru keyrðar af bakvinnslu (worker) innan 15 mínútna. Óvirkt
          verk keyrir ekki eftir áætlun en má keyra handvirkt.
        </small>
      </p>

      <h2>Gagnalindir</h2>
      <div className={styles.scroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Lind</th>
              <th>Flokkun</th>
              <th>Síðast hlaðið</th>
              <th className="num">Raðir</th>
              <th>Síðasta villa</th>
              <th>Vatnsmerki</th>
            </tr>
          </thead>
          <tbody>
            {srcs.map((s) => (
              <tr key={s.source_code}>
                <td>
                  <strong>{s.name}</strong>
                  <br />
                  <span className={styles.mono}>{s.source_code}</span>
                  {s.enabled ? "" : " (óvirk)"}
                </td>
                <td>
                  {CLASSIFICATION_LABEL[s.classification] ?? s.classification}
                </td>
                <td>{dateTime(s.last_loaded_at)}</td>
                <td className="num">{num(s.last_rows)}</td>
                <td>{dateTime(s.last_failed_at)}</td>
                <td className={styles.mono}>
                  {Object.entries(s.watermarks ?? {})
                    .filter(([k]) => k !== "headers")
                    .map(([k, v]) => (
                      <div key={k}>
                        {k}: {String(v).slice(0, 40)}
                      </div>
                    ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Afstemmingar</h2>
      <div className={styles.scroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Athugun</th>
              <th>Vinstri</th>
              <th>Hægri</th>
              <th>Niðurstaða</th>
              <th>Hvenær</th>
            </tr>
          </thead>
          <tbody>
            {rec.map((r) => (
              <tr key={r.check_code}>
                <td className={styles.mono}>{r.check_code}</td>
                <td>
                  {r.left_label}: {num(r.left_count)}
                </td>
                <td>
                  {r.right_label}: {num(r.right_count)}
                  {r.expected_difference
                    ? ` (vænt frávik ${num(r.expected_difference)})`
                    : ""}
                </td>
                <td>
                  <span
                    className={`${styles.status} ${r.passed ? styles.ok : styles.bad}`}
                  >
                    {r.passed ? "Stemmir" : "Stemmir ekki"}
                  </span>
                </td>
                <td>{dateTime(r.checked_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
