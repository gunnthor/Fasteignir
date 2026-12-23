// Tilkynningar (§21, §9): watches, generated notifications and the e-mail
// outbox, with the generate and send jobs and retrying a failed message.
import Link from "next/link";
import styles from "@/components/admin.module.css";
import { dateTime, STATUS_LABEL } from "@/lib/admin/format";
import {
  jobs,
  notificationKinds,
  notificationSummary,
  outbox,
  outboxSummary,
  watchBreakdown,
} from "@/lib/admin/queries";
import { requireAdmin } from "@/lib/auth/session";
import { num } from "@/lib/format";
import { outboxAction, requestJob } from "../actions";

type Props = { searchParams: Promise<{ stada?: string }> };

const KIND: Record<string, string> = {
  listed: "Auglýst",
  price_changed: "Verð breyttist",
  removed: "Ekki lengur auglýst",
  relisted: "Auglýst aftur",
  sold_reported: "Seld skv. auglýsanda",
  sold_confirmed: "Sala staðfest í kaupskrá",
  registered_sale: "Sala skráð í kaupskrá",
  valuation_changed: "Verðmat breyttist",
  renovation_found: "Framkvæmd skráð",
  instant: "Strax",
  daily_digest: "Dagleg samantekt",
  weekly_digest: "Vikuleg samantekt",
};
const TARGET: Record<string, string> = {
  property: "Eign",
  address: "Staðfang",
  street: "Gata",
  area: "Póstnúmer",
  listing: "Auglýsing",
  search: "Vistuð leit",
};
const FREQUENCY: Record<string, string> = {
  instant: "strax",
  daily: "daglega",
  weekly: "vikulega",
  web: "aðeins á vefnum",
};
const OUTBOX: Record<string, string> = {
  pending: "Í biðröð",
  sending: "Í sendingu",
  sent: "Sent",
  failed: "Mistókst",
  suppressed: "Hætt við",
};
const outboxClass = (s: string) =>
  s === "sent" ? styles.ok : s === "failed" ? styles.bad : styles.warn;

export default async function NotificationsAdminPage({ searchParams }: Props) {
  await requireAdmin();
  const raw = (await searchParams).stada;
  const status = raw && raw in OUTBOX ? raw : null;
  const [summary, watches, kinds, boxes, list, js] = await Promise.all([
    notificationSummary(),
    watchBreakdown(),
    notificationKinds(),
    outboxSummary(),
    outbox(status ?? (raw === "allt" ? null : "failed")),
    jobs(),
  ]);
  const shown = status ?? (raw === "allt" ? null : "failed");
  const notifyJobs = js.filter((j) => j.job_name.startsWith("notifications_"));
  const failed = boxes.find((b) => b.status === "failed")?.n ?? 0;
  const tiles: [string, number][] = [
    ["Virkar vaktanir", summary.watches],
    ["Notendur með vöktun", summary.watchers],
    ["Tilkynningar (7 dagar)", summary.week],
    ["Tilkynningar (30 dagar)", summary.month],
    ["Ólesnar tilkynningar", summary.unread],
    ["Póstar sem mistókust", failed],
    ["Notendur sem afþökkuðu tölvupóst", summary.email_off],
  ];
  return (
    <>
      <h1>Tilkynningar</h1>
      <p>
        <span className={styles.mono}>notifications_generate</span> býr til
        tilkynningar úr breytingum á auglýsingum, kaupskrá, verðmati og
        framkvæmdasögu; <span className={styles.mono}>notifications_send</span>{" "}
        sendir tölvupóst úr biðröðinni.
      </p>
      <p className="notice" role="status" data-testid="email-status">
        {summary.email_enabled
          ? "Tölvupóstur er virkur í stillingum."
          : "Tölvupóstur er óvirkur í stillingum: tilkynningar birtast aðeins á vefnum."}{" "}
        Póstar eru aðeins sendir ef bakvinnslan er líka stillt til þess (
        <span className={styles.mono}>NOTIFY_EMAIL_LIVE</span>); annars eru þeir
        skrifaðir í skrá á þjóninum og merktir sendir. Stillingin er í{" "}
        <Link href="/kerfisstjorn/stillingar">Kerfisstillingum</Link> (
        <span className={styles.mono}>notifications.email_enabled</span>).
      </p>
      <div className={styles.tiles}>
        {tiles.map(([label, value]) => (
          <div key={label} className={styles.tile}>
            <strong>{num(value)}</strong>
            <span>{label}</span>
          </div>
        ))}
      </div>

      <h2>Verk</h2>
      <div className={styles.scroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Verk</th>
              <th>Síðasta keyrsla</th>
              <th>Staða</th>
              <th>Síðast tókst</th>
              <th>Aðgerðir</th>
            </tr>
          </thead>
          <tbody>
            {notifyJobs.map((j) => (
              <tr key={j.job_name}>
                <td>
                  <Link
                    href={`/kerfisstjorn/keyrslur?verk=${j.job_name}`}
                    className={styles.mono}
                  >
                    {j.job_name}
                  </Link>
                  {j.enabled ? "" : " (óvirkt)"}
                  {j.last_error && (
                    <div className={styles.error}>{j.last_error}</div>
                  )}
                </td>
                <td>{dateTime(j.last_started_at)}</td>
                <td>
                  {j.last_status
                    ? (STATUS_LABEL[j.last_status] ?? j.last_status)
                    : "—"}
                </td>
                <td>{dateTime(j.last_success_at)}</td>
                <td>
                  {j.pending_requests > 0 ? (
                    <span className={styles.status}>Í biðröð</span>
                  ) : (
                    <form action={requestJob} className={styles.inline}>
                      <input type="hidden" name="job" value={j.job_name} />
                      <button className={styles.small}>Keyra núna</button>
                    </form>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Vaktanir</h2>
      {watches.length === 0 ? (
        <p className="notice">Engar virkar vaktanir.</p>
      ) : (
        <div className={styles.scroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Hvað er vaktað</th>
                <th>Tíðni</th>
                <th className="num">Vaktanir</th>
              </tr>
            </thead>
            <tbody>
              {watches.map((w) => (
                <tr key={`${w.target_type}-${w.frequency}`}>
                  <td>{TARGET[w.target_type] ?? w.target_type}</td>
                  <td>{FREQUENCY[w.frequency] ?? w.frequency}</td>
                  <td className="num">{num(w.watches)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2>Tilkynningar síðustu 30 daga</h2>
      {kinds.length === 0 ? (
        <p className="notice">Engar tilkynningar síðustu 30 daga.</p>
      ) : (
        <div className={styles.scroll}>
          <table className={styles.table} data-testid="notification-kinds">
            <thead>
              <tr>
                <th>Tegund</th>
                <th className="num">7 dagar</th>
                <th className="num">30 dagar</th>
                <th>Síðast</th>
              </tr>
            </thead>
            <tbody>
              {kinds.map((k) => (
                <tr key={k.kind}>
                  <td>{KIND[k.kind] ?? k.kind}</td>
                  <td className="num">{num(k.week)}</td>
                  <td className="num">{num(k.month)}</td>
                  <td>{dateTime(k.latest)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2>Póstbiðröð</h2>
      <nav className={styles.filters} aria-label="Staða pósta">
        {[
          ...boxes.map((b) => [b.status, `${OUTBOX[b.status]} (${num(b.n)})`]),
          ["allt", "Allir"],
        ].map(([key, label]) => (
          <Link
            key={key}
            href={`/kerfisstjorn/tilkynningar?stada=${key}`}
            aria-current={(shown ?? "allt") === key ? "true" : undefined}
          >
            {label}
          </Link>
        ))}
      </nav>
      {list.length === 0 ? (
        <p className="notice">
          {shown === "failed"
            ? "Enginn póstur hefur mistekist."
            : "Engir póstar í þessum flokki."}
        </p>
      ) : (
        <div className={styles.scroll}>
          <table className={styles.table} data-testid="outbox">
            <thead>
              <tr>
                <th>Stofnað</th>
                <th>Viðtakandi</th>
                <th>Efni</th>
                <th>Tegund</th>
                <th>Staða</th>
                <th className="num">Tilraunir</th>
                <th>Aðgerðir</th>
              </tr>
            </thead>
            <tbody>
              {list.map((o) => (
                <tr key={o.outbox_id}>
                  <td>{dateTime(o.created_at)}</td>
                  <td>{o.to_address}</td>
                  <td>
                    {o.subject}
                    {o.last_error && (
                      <div className={styles.error}>{o.last_error}</div>
                    )}
                  </td>
                  <td>{KIND[o.kind] ?? o.kind}</td>
                  <td>
                    <span
                      className={`${styles.status} ${outboxClass(o.status)}`}
                    >
                      {OUTBOX[o.status] ?? o.status}
                    </span>
                    {o.status === "sent" && (
                      <>
                        <br />
                        <small>{dateTime(o.sent_at)}</small>
                      </>
                    )}
                    {o.status === "pending" && (
                      <>
                        <br />
                        <small>Næst: {dateTime(o.next_attempt_at)}</small>
                      </>
                    )}
                  </td>
                  <td className="num">{num(o.attempts)}</td>
                  <td>
                    {(o.status === "failed" || o.status === "pending") && (
                      <form action={outboxAction} className={styles.inline}>
                        <input type="hidden" name="id" value={o.outbox_id} />
                        {o.status === "failed" && (
                          <button
                            className={styles.small}
                            name="op"
                            value="retry"
                          >
                            Reyna aftur
                          </button>
                        )}
                        <button
                          className={styles.small}
                          name="op"
                          value="suppress"
                        >
                          Hætta við
                        </button>
                      </form>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p>
        <small>
          „Reyna aftur“ setur póstinn aftur í biðröð og hann er sendur í næstu
          keyrslu ef tölvupóstur er virkur; mistakist hann aftur eftir fimm
          tilraunir er hætt.
        </small>
      </p>
    </>
  );
}
