import type { Metadata } from "next";
import Link from "next/link";
import styles from "@/components/admin.module.css";
import { dateTime } from "@/lib/admin/format";
import {
  myProperties,
  notifications,
  RELATION_LABEL,
  watches,
} from "@/lib/app/user-data";
import { connection } from "next/server";
import { requireUser } from "@/lib/auth/session";
import { databaseConfigured, getPool } from "@/lib/db/pool";
import { listPlans } from "@/lib/app/maintenance";
import { date, num, numberIS, percent, sqm } from "@/lib/format";
import { logout } from "../innskraning/actions";
import {
  markReadAction,
  removePropertyAction,
  removeWatchAction,
} from "./actions";
import {
  AddPropertyForm,
  AddWatchForm,
  EmailPreferenceForm,
  PropertyDetailsForm,
  WatchSettingsForm,
} from "./forms";
import {
  hasCorrections,
  personalEstimate,
  readInputs,
} from "@/lib/app/personal-valuation";
import {
  emailPreference,
  EVENT_LABEL,
  eventsFor,
  FREQUENCIES,
  FREQUENCY_LABEL,
} from "@/lib/app/notification-prefs";

export const metadata: Metadata = {
  title: "Mínar eignir",
  robots: { index: false },
};

const LISTING: Record<string, string> = {
  active: "Í auglýsingu",
  reserved: "Frátekin",
  unavailable: "Sást ekki í síðustu sókn",
  removed: "Ekki lengur auglýst",
  sold_reported: "Seld skv. auglýsanda",
  sold_confirmed: "Sala staðfest í kaupskrá",
  out_of_scope: "Utan vaktaðra póstnúmera",
};
const WATCH_TYPE: Record<string, string> = {
  property: "Eign",
  address: "Staðfang",
  street: "Gata",
  area: "Póstnúmer",
  listing: "Auglýsing",
  search: "Leit",
};
const FREQUENCY_OPTIONS = FREQUENCIES.map((value) => ({
  value,
  label: FREQUENCY_LABEL[value],
}));

export default async function MyPropertiesPage() {
  await connection(); // per request, also in a build without DATABASE_URL
  if (!databaseConfigured())
    return (
      <main id="main" className={styles.page}>
        <h1>Mínar eignir</h1>
        <p className="notice">
          Aðgangar eru ekki virkir á þessari uppsetningu.
        </p>
      </main>
    );
  const user = await requireUser("/minar-eignir");
  const db = getPool();
  const [props, ws, notes, plans, pref, emailSetting] = await Promise.all([
    myProperties(db, user.userId),
    watches(db, user.userId),
    notifications(db, user.userId),
    listPlans(db, user.userId),
    emailPreference(db, user.userId),
    db.query<{ v: boolean }>(
      "SELECT (value::text = 'true') AS v FROM ops.system_settings WHERE key = 'notifications.email_enabled'",
    ),
  ]);
  const emailLive = emailSetting.rows[0]?.v ?? false;
  // The user's own estimate where corrections or exclusions apply (D40).
  const today = new Date().toISOString().slice(0, 10);
  const personal = new Map(
    await Promise.all(
      props
        .filter(
          (p) =>
            p.fastnum &&
            (hasCorrections(p.corrections ?? {}) ||
              readInputs(p.valuation_inputs).exclude.length > 0),
        )
        .map(
          async (p) =>
            [
              p.user_property_id,
              await personalEstimate(
                p.fastnum,
                p.corrections ?? {},
                readInputs(p.valuation_inputs),
                today,
              ),
            ] as const,
        ),
    ),
  );
  const unread = notes.filter((n) => !n.read_at).length;
  return (
    <main id="main" className={styles.page}>
      <span className="eyebrow">
        MÍNAR EIGNIR · {user.displayName ?? user.email}
      </span>
      <h1>Mínar eignir</h1>
      <div className={styles.inline}>
        {user.role === "admin" && (
          <Link href="/kerfisstjorn">Kerfisstjórn</Link>
        )}
        <Link href="/samanburdur/eignir">Bera saman eignir</Link>
        <Link href="/adgangur">Breyta lykilorði</Link>
        <form action={logout} className={styles.inline}>
          <button className={styles.small}>Skrá út</button>
        </form>
      </div>
      <p>
        Aðeins þú sérð þennan lista. Fasteignamat og sölur koma úr opinberum
        skrám; ásett verð úr auglýsingum.
      </p>

      {props.length === 0 ? (
        <p className="notice">
          Engar eignir enn. Bættu við eign með fastanúmeri eða smelltu á
          „Fylgjast með“ á síðu eignar.
        </p>
      ) : (
        <div className={styles.scroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Eign</th>
                <th>Tengsl</th>
                <th className="num">Stærð</th>
                <th className="num">Byggt</th>
                <th>Síðasta sala</th>
                <th className="num">Fasteignamat</th>
                <th className="num">Áætlað verð</th>
                <th>Auglýsing</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {props.map((p) => (
                <tr key={p.user_property_id}>
                  <td>
                    {p.fastnum ? (
                      <Link href={`/eign/${p.fastnum}`}>
                        {p.label ?? p.address ?? p.fastnum}
                      </Link>
                    ) : (
                      (p.label ?? p.address)
                    )}
                    <br />
                    <small>
                      {p.address}
                      {p.postcode ? `, ${p.postcode}` : ""} · {p.fastnum}
                    </small>
                    <br />
                    <Link
                      href={`/minar-eignir/${p.user_property_id}`}
                      data-testid="my-property-link"
                    >
                      Skrár, skjöl og nágrenni →
                    </Link>
                  </td>
                  <td>{RELATION_LABEL[p.relation]}</td>
                  <td className="num">{sqm(p.area_m2)}</td>
                  <td className="num">{p.built_year ?? "—"}</td>
                  <td>
                    {p.last_sale_date
                      ? `${date(p.last_sale_date)} · ${num(p.last_sale_price)} kr.`
                      : "—"}
                  </td>
                  <td className="num">
                    {p.assessment ? `${num(p.assessment)} kr.` : "—"}
                  </td>
                  <td className="num">
                    {p.estimate !== null ? (
                      <>
                        {num(p.estimate)} kr.
                        {p.first_estimate !== null &&
                          p.first_estimate_on !== p.estimate_on && (
                            <>
                              <br />
                              <small>
                                {percent(
                                  (p.estimate / p.first_estimate - 1) * 100,
                                )}{" "}
                                frá {date(p.first_estimate_on!)}
                              </small>
                            </>
                          )}
                      </>
                    ) : (
                      "—"
                    )}
                    {personal.get(p.user_property_id)?.estimate.result && (
                      <>
                        <br />
                        <small data-testid="personal-estimate-cell">
                          þitt mat{" "}
                          {num(
                            personal.get(p.user_property_id)!.estimate.result!
                              .central,
                          )}{" "}
                          kr.
                        </small>
                      </>
                    )}
                  </td>
                  <td>
                    {p.listing_status ? (
                      <>
                        {LISTING[p.listing_status] ?? p.listing_status}
                        {p.listing_price ? (
                          <>
                            <br />
                            {num(p.listing_price)} kr.
                          </>
                        ) : null}
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>
                    <form action={removePropertyAction}>
                      <input
                        type="hidden"
                        name="id"
                        value={p.user_property_id}
                      />
                      <button className={styles.small}>Fjarlægja</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <AddPropertyForm />

      {props.length > 0 && (
        <>
          <h2>Kaupverð, eignarhlutur og athugasemdir</h2>
          <p>
            Upplýsingarnar eru aðeins þínar og breyta engu í opinberum gögnum.
            Áætlað verð er reiknað daglega úr þinglýstum sölum fyrir eignir á
            listanum; það er ekki löggilt verðmat.
          </p>
          {props.map((p) => {
            const plan = plans.find(
              (x) => x.fastnum && x.fastnum === p.fastnum,
            );
            const share = (p.ownership_pct ?? 100) / 100;
            const change =
              p.estimate !== null && p.purchase_price !== null
                ? p.estimate - p.purchase_price
                : null;
            return (
              <details key={p.user_property_id} data-testid="property-details">
                <summary>
                  <strong>{p.label ?? p.address ?? p.fastnum}</strong>
                  {p.purchase_price !== null &&
                    ` · keypt${p.purchase_date ? ` ${date(p.purchase_date)}` : ""} á ${num(p.purchase_price)} kr.`}
                  {change !== null &&
                    ` · nafnverðsbreyting ${change >= 0 ? "+" : "−"}${num(Math.abs(change))} kr. (${percent((change / p.purchase_price!) * 100)})`}
                </summary>
                {change !== null && share < 1 && (
                  <p>
                    Þinn hlutur ({numberIS(share * 100, 2)}%): áætlað{" "}
                    {num(p.estimate! * share)} kr., breyting{" "}
                    {change >= 0 ? "+" : "−"}
                    {num(Math.abs(change * share))} kr. Nafnverð, án verðbólgu,
                    kostnaðar eða endurbóta.
                  </p>
                )}
                <PropertyDetailsForm
                  id={p.user_property_id}
                  purchasePrice={p.purchase_price}
                  purchaseDate={p.purchase_date}
                  ownershipPct={p.ownership_pct}
                  notes={p.notes}
                />
                {p.fastnum && (
                  <p>
                    <Link
                      className="primary-link"
                      href={
                        plan
                          ? `/vidhald?plan=${plan.plan_id}`
                          : `/vidhald?fastnum=${p.fastnum}`
                      }
                    >
                      {plan
                        ? `Viðhaldsáætlun: ${plan.name}`
                        : "Gera viðhaldsáætlun fyrir eignina"}
                    </Link>
                  </p>
                )}
              </details>
            );
          })}
        </>
      )}

      <h2>Viðhaldsáætlanir</h2>
      {plans.length === 0 ? (
        <p>
          Engar vistaðar áætlanir.{" "}
          <Link className="primary-link" href="/vidhald">
            Gera viðhaldsáætlun
          </Link>
        </p>
      ) : (
        <ul>
          {plans.map((p) => (
            <li key={p.plan_id}>
              <Link
                className="primary-link"
                href={`/vidhald?plan=${p.plan_id}`}
              >
                {p.name}
              </Link>
              {p.address ? ` · ${p.address}` : ""} · breytt {date(p.updated_at)}
            </li>
          ))}
        </ul>
      )}

      <h2 id="voktun">Vöktun</h2>
      <div className={styles.card} data-testid="email-settings">
        <p>
          {pref?.emailNotifications ? (
            <>
              Tilkynningar eru sendar á <strong>{pref.email}</strong> eftir
              tíðni hverrar vöktunar.
            </>
          ) : (
            <>
              <strong>Enginn tölvupóstur er sendur</strong>
              {pref?.changedBy === "link" && pref.changedAt
                ? ` (afþakkað með hlekk í tölvupósti ${date(pref.changedAt)})`
                : ""}
              ; tilkynningar birtast aðeins hér.
            </>
          )}
          {!emailLive &&
            " Kerfisstjóri hefur ekki virkjað póstsendingar, svo í bili birtast tilkynningar aðeins hér."}
        </p>
        <EmailPreferenceForm on={pref?.emailNotifications ?? true} />
      </div>
      {ws.length === 0 ? (
        <p>Engin vöktun.</p>
      ) : (
        <div className={styles.scroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Viðfang</th>
                <th>Tegund</th>
                <th>Tilkynningar</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {ws.map((w) => (
                <tr key={w.watch_id}>
                  <td>
                    {w.target_type === "property" ? (
                      <Link href={`/eign/${w.target_key}`}>
                        {w.label ?? w.target_key}
                      </Link>
                    ) : w.target_type === "search" ? (
                      <Link href={`/auglysingar?${w.target_key}`}>
                        {w.label ?? "Vistuð leit"}
                      </Link>
                    ) : (
                      (w.label ?? w.target_key.replace("|", ", "))
                    )}
                  </td>
                  <td>{WATCH_TYPE[w.target_type]}</td>
                  <td>
                    <WatchSettingsForm
                      id={w.watch_id}
                      frequency={w.frequency}
                      events={w.events}
                      frequencies={FREQUENCY_OPTIONS}
                      eventOptions={eventsFor(w.target_type).map((e) => ({
                        value: e,
                        label: EVENT_LABEL[e] ?? e,
                      }))}
                    />
                  </td>
                  <td>
                    <form action={removeWatchAction}>
                      <input type="hidden" name="id" value={w.watch_id} />
                      <button className={styles.small}>Hætta vöktun</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <AddWatchForm />

      <h2 id="tilkynningar">
        Tilkynningar{unread ? ` (${unread} ólesnar)` : ""}
      </h2>
      {notes.length === 0 ? (
        <p>Engar tilkynningar enn.</p>
      ) : (
        <>
          {unread > 0 && (
            <form action={markReadAction}>
              <button className={styles.small}>Merkja allt lesið</button>
            </form>
          )}
          <ul>
            {notes.map((n) => (
              <li
                key={n.notification_id}
                style={{ fontWeight: n.read_at ? 400 : 600 }}
              >
                {dateTime(n.event_at)}:{" "}
                {n.url ? <Link href={n.url}>{n.title}</Link> : n.title}.{" "}
                {n.body}
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}
