import Link from "next/link";
import styles from "@/components/admin.module.css";
import {
  CLASSIFICATION_LABEL,
  dateTime,
  FREQUENCY_LABEL,
  STATUS_LABEL,
} from "@/lib/admin/format";
import { auditLog, jobs, sourceDetails } from "@/lib/admin/queries";
import {
  age,
  ENABLE_BLOCKED,
  freshness,
  FRESHNESS_LABEL,
} from "@/lib/admin/rules";
import { num, numberIS } from "@/lib/format";
import { requireAdmin } from "@/lib/auth/session";
import { setSourceEnabledAction } from "../actions";
import { JobScheduleForm } from "./job-form";

const FRESH_CLASS = {
  fresh: styles.ok,
  stale: styles.bad,
  never: styles.warn,
  unscheduled: "",
};

const ACTION_LABEL: Record<string, string> = {
  job_schedule_changed: "Áætlun breytt",
  job_enabled: "Verk virkjað",
  job_disabled: "Verk gert óvirkt",
  source_enabled: "Lind virkjuð",
  source_disabled: "Lind gerð óvirk",
};
const FIELD_LABEL: Record<string, string> = {
  enabled: "virkt",
  frequency: "tíðni",
  timeout_seconds: "tímamörk (s)",
  max_attempts: "tilraunir",
};
const show = (v: unknown) =>
  typeof v === "boolean"
    ? v
      ? "já"
      : "nei"
    : typeof v === "number"
      ? num(v)
      : (FREQUENCY_LABEL[String(v)] ?? String(v));

export default async function SourcesPage() {
  await requireAdmin();
  const [srcs, js, history] = await Promise.all([
    sourceDetails(),
    jobs(),
    auditLog(Object.keys(ACTION_LABEL), 20),
  ]);
  const now = new Date();
  return (
    <>
      <h1>Gagnalindir</h1>
      <p>
        Óvirk gagnalind er ekki sótt eftir áætlun (handvirk keyrsla er enn
        möguleg). Lindir sem eru flokkaðar takmarkaðar eða ekki aðgengilegar má
        ekki virkja. Ferskleiki miðast við síðustu heppnuðu keyrslu eða keyrslu
        sem fann heimildina óbreytta; lind telst úrelt ef tvær áætlaðar keyrslur
        hafa fallið niður.
      </p>
      <div className={styles.scroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Lind</th>
              <th>Flokkun</th>
              <th>Ferskleiki</th>
              <th>Síðasta lota</th>
              <th>Vatnsmerki</th>
              <th className="num">Hafnaðar færslur</th>
              <th>Staða</th>
            </tr>
          </thead>
          <tbody>
            {srcs.map((s) => {
              const f = freshness(s.last_checked_at, s.frequencies, now);
              const blocked = ENABLE_BLOCKED.includes(s.classification);
              return (
                <tr key={s.source_code}>
                  <td>
                    <strong>{s.name}</strong>
                    <br />
                    <span className={styles.mono}>{s.source_code}</span>
                    <br />
                    <small>{s.access_method}</small>
                    {s.jobs.length > 0 && (
                      <>
                        <br />
                        <small>
                          Verk:{" "}
                          {s.jobs.map((j, i) => (
                            <span key={j}>
                              {i > 0 && ", "}
                              <Link
                                href={`/kerfisstjorn/keyrslur?verk=${encodeURIComponent(j)}`}
                                className={styles.mono}
                              >
                                {j}
                              </Link>
                            </span>
                          ))}
                        </small>
                      </>
                    )}
                  </td>
                  <td>
                    {CLASSIFICATION_LABEL[s.classification] ?? s.classification}
                    {s.min_request_interval_ms > 0 && (
                      <>
                        <br />
                        <small>
                          Bið milli beiðna:{" "}
                          {numberIS(s.min_request_interval_ms / 1000, 1)} s
                        </small>
                      </>
                    )}
                  </td>
                  <td>
                    <span
                      className={`${styles.status} ${FRESH_CLASS[f.state]}`}
                    >
                      {FRESHNESS_LABEL[f.state]}
                    </span>
                    <br />
                    <small>Athugað {age(f.ageHours)}</small>
                  </td>
                  <td>
                    {s.last_batch_id ? (
                      <>
                        Lota {s.last_batch_id} · {dateTime(s.last_loaded_at)}
                        <br />
                        <small>{num(s.last_rows)} raðir</small>
                      </>
                    ) : (
                      "—"
                    )}
                    {s.last_failed_at && (
                      <div className={styles.error}>
                        Síðasta misheppnaða lota: {dateTime(s.last_failed_at)}
                      </div>
                    )}
                  </td>
                  <td className={styles.mono}>
                    {Object.entries(s.watermarks ?? {})
                      .filter(([k]) => k !== "headers")
                      .map(([k, v]) => (
                        <div key={k}>
                          {k}: {String(v).slice(0, 40)}
                        </div>
                      ))}
                    {s.watermarks_at && (
                      <small>Uppfært {dateTime(s.watermarks_at)}</small>
                    )}
                  </td>
                  <td className="num">
                    {num(s.open_rejections)}
                    {s.rejection_reasons.map((r) => (
                      <div key={r.reason}>
                        <small>
                          <span className={styles.mono}>{r.reason}</span>:{" "}
                          {num(r.n)}
                        </small>
                      </div>
                    ))}
                  </td>
                  <td>
                    {s.enabled ? "Virk" : "Óvirk"}{" "}
                    {(s.enabled || !blocked) && (
                      <form
                        action={setSourceEnabledAction}
                        className={styles.inline}
                      >
                        <input
                          type="hidden"
                          name="source"
                          value={s.source_code}
                        />
                        <button
                          className={styles.small}
                          name="enabled"
                          value={s.enabled ? "0" : "1"}
                          aria-label={`${s.enabled ? "Gera óvirka" : "Virkja"}: ${s.name}`}
                        >
                          {s.enabled ? "Gera óvirka" : "Virkja"}
                        </button>
                      </form>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p>
        <small>
          Hafnaðar færslur eru endurmetnar sjálfkrafa við hverja nýja skrá frá
          heimildinni: þær sem standast nú prófanir lokast. Sama skrá er ekki
          lesin tvisvar (hver skrá er ein lota), svo ekki er boðið upp á að
          endurvinna þær handvirkt.
        </small>
      </p>

      <h2>Áætlun verka</h2>
      <p>
        Bakvinnslan keyrir hvern tíðniflokk á föstum tíma (á 3 klst. fresti,
        daglega, vikulega, mánaðarlega); „Eftir þörfum“ keyrir aðeins þegar
        beðið er um það. Tímamörk stöðva keyrslu sem dregst, og misheppnuð
        keyrsla er reynd aftur þar til fjölda tilrauna er náð.
      </p>
      <div className={styles.scroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Verk</th>
              <th>Síðasta keyrsla</th>
              <th>Áætlun</th>
            </tr>
          </thead>
          <tbody>
            {js.map((j) => (
              <tr key={j.job_name}>
                <td>
                  <span className={styles.mono}>{j.job_name}</span>
                  <br />
                  <small>{j.description}</small>
                </td>
                <td>
                  {j.last_status
                    ? `${STATUS_LABEL[j.last_status] ?? j.last_status} · ${dateTime(j.last_started_at)}`
                    : "—"}
                </td>
                <td>
                  <JobScheduleForm
                    job={j.job_name}
                    enabled={j.enabled}
                    frequency={j.frequency}
                    timeoutSeconds={j.timeout_seconds}
                    maxAttempts={j.max_attempts}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Breytingasaga</h2>
      {history.length === 0 ? (
        <p>Engar breytingar skráðar.</p>
      ) : (
        <div className={styles.scroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Hvenær</th>
                <th>Hver</th>
                <th>Aðgerð</th>
                <th>Hvað</th>
                <th>Breyting</th>
              </tr>
            </thead>
            <tbody>
              {history.map((h, i) => (
                <tr key={i}>
                  <td>{dateTime(h.at)}</td>
                  <td>{h.email ?? "—"}</td>
                  <td>{ACTION_LABEL[h.action] ?? h.action}</td>
                  <td className={styles.mono}>{h.entity_key}</td>
                  <td>
                    {h.action === "job_schedule_changed" && h.detail
                      ? Object.entries(h.detail)
                          .map(([k, v]) => {
                            const c = v as { from: unknown; to: unknown };
                            return `${FIELD_LABEL[k] ?? k}: ${show(c.from)} → ${show(c.to)}`;
                          })
                          .join("; ")
                      : ""}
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
