import styles from "@/components/admin.module.css";
import { dateTime } from "@/lib/admin/format";
import { auditLog, settings } from "@/lib/admin/queries";
import { formatSetting, inputValue, SETTINGS } from "@/lib/admin/rules";
import { requireAdmin } from "@/lib/auth/session";
import { SettingForm } from "./setting-form";

const kindOf = (key: string, value: unknown) => {
  const spec = SETTINGS[key];
  if (spec) return spec.kind;
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return "number";
  return "text";
};

export default async function SettingsPage() {
  await requireAdmin();
  const [rows, history] = await Promise.all([
    settings(),
    auditLog(["setting_changed"], 20),
  ]);
  return (
    <>
      <h1>Kerfisstillingar</h1>
      <p>
        Stillingar sem bakvinnslan les í hverri keyrslu; breyting tekur gildi í
        næstu keyrslu viðkomandi verks. Gildi eru staðfest á netþjóni og hver
        breyting er skráð.
      </p>
      <div className={styles.scroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Stilling</th>
              <th>Gildi</th>
              <th>Leyfilegt</th>
              <th>Breyta</th>
              <th>Síðast breytt</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => {
              const spec = SETTINGS[s.key];
              const kind = kindOf(s.key, s.value);
              return (
                <tr key={s.key}>
                  <td>
                    <strong>{spec?.label ?? s.key}</strong>
                    <br />
                    <span className={styles.mono}>{s.key}</span>
                    {s.description && (
                      <>
                        <br />
                        <small>{s.description}</small>
                      </>
                    )}
                    {spec && (
                      <>
                        <br />
                        <small>Notað af: {spec.readBy}</small>
                      </>
                    )}
                  </td>
                  <td>{formatSetting(s.key, s.value)}</td>
                  <td>
                    {spec && spec.kind !== "boolean"
                      ? `${formatSetting(s.key, spec.min)} – ${formatSetting(s.key, spec.max)}${spec.kind === "integer" ? ", heil tala" : ""}`
                      : kind === "boolean"
                        ? "Já eða nei"
                        : "—"}
                  </td>
                  <td>
                    <SettingForm
                      settingKey={s.key}
                      label={spec?.label ?? s.key}
                      kind={kind}
                      value={inputValue(s.value)}
                    />
                  </td>
                  <td>
                    {dateTime(s.updated_at)}
                    {s.updated_by && (
                      <>
                        <br />
                        <small>{s.updated_by_email ?? s.updated_by}</small>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <h2>Breytingasaga</h2>
      {history.length === 0 ? (
        <p>Engum stillingum hefur verið breytt hér.</p>
      ) : (
        <div className={styles.scroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Hvenær</th>
                <th>Hver</th>
                <th>Stilling</th>
                <th>Fyrra gildi</th>
                <th>Nýtt gildi</th>
              </tr>
            </thead>
            <tbody>
              {history.map((h, i) => (
                <tr key={i}>
                  <td>{dateTime(h.at)}</td>
                  <td>{h.email ?? "—"}</td>
                  <td className={styles.mono}>{h.entity_key}</td>
                  <td>{formatSetting(h.entity_key ?? "", h.detail?.from)}</td>
                  <td>{formatSetting(h.entity_key ?? "", h.detail?.to)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
