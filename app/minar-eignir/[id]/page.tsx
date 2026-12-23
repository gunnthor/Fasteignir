// One property in Mínar eignir (§18): estimate and its history, purchase and
// nominal change, official assessment, maintenance plan forecast, known and
// own renovations, expenses, inspections, quotes and projects, documents,
// personal corrections, nearby sales and advertisements, and notifications.
// Everything personal here is the signed-in user's own (lib/app/*).
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import styles from "@/components/admin.module.css";
import own from "./page.module.css";
import { askingGap } from "@/components/property-db-sections";
import { ValuationChart } from "@/components/valuation-chart";
import { dateTime } from "@/lib/admin/format";
import { listPlans, planForecast } from "@/lib/app/maintenance";
import { nearby, NEARBY_MONTHS, NEARBY_RADIUS_M } from "@/lib/app/nearby";
import {
  compareQuotes,
  CORRECTION_LABEL,
  DOCUMENT_TYPES,
  listRecords,
  RECORD_KINDS,
  RECORD_STATUS,
  recordTotals,
  type Corrections,
} from "@/lib/app/records";
import {
  myProperties,
  notifications,
  RELATION_LABEL,
} from "@/lib/app/user-data";
import { requireUser } from "@/lib/auth/session";
import { databaseConfigured, getPool } from "@/lib/db/pool";
import { date, num, numberIS, percent, sqm } from "@/lib/format";
import { ACTION, COMPONENT } from "@/lib/listing-renovations";
import { propertyRecord } from "@/lib/property-db";
import { deleteDocumentAction, deleteRecordAction } from "../actions";
import {
  AddRecordForm,
  AssumptionsForm,
  CorrectionsForm,
  ExclusionsForm,
  UploadForm,
} from "./forms";
import { personalEstimate, readInputs } from "@/lib/app/personal-valuation";
import {
  ASSUMPTIONS,
  assumptionsParam,
  hasInputs,
} from "@/lib/valuation-inputs";

export const metadata: Metadata = {
  title: "Mínar eignir · eign",
  robots: { index: false },
};

const TYPE: Record<string, string> = {
  apartment: "Íbúð í fjölbýli",
  house: "Sérbýli",
  other: "Annað",
};
const LISTING: Record<string, string> = {
  active: "Í auglýsingu",
  reserved: "Frátekin",
};
const kr = (n: number | null | undefined) =>
  n == null ? "—" : `${num(n)} kr.`;
const size = (b: number) =>
  b < 1024 * 1024
    ? `${numberIS(b / 1024, 0)} kB`
    : `${numberIS(b / 1024 / 1024, 1)} MB`;

export default async function MyPropertyPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await connection();
  if (!databaseConfigured()) notFound();
  const raw = (await params).id;
  const user = await requireUser(`/minar-eignir/${raw}`);
  if (!/^\d{1,12}$/u.test(raw)) notFound();
  const id = Number(raw);
  const db = getPool();
  const [props, records, notes, plans] = await Promise.all([
    myProperties(db, user.userId),
    listRecords(db, user.userId),
    notifications(db, user.userId, 200),
    listPlans(db, user.userId),
  ]);
  const p = props.find((x) => x.user_property_id === id);
  if (!p) notFound();
  const mine = records.records.filter((r) => r.user_property_id === id);
  const docs = records.documents.filter((d) => d.user_property_id === id);
  const totals = recordTotals(mine);
  const quotes = compareQuotes(mine);
  const c: Corrections = p.corrections ?? {};
  const inputs = readInputs(p.valuation_inputs);
  const today = new Date().toISOString().slice(0, 10);
  const [record, around, plan, personal] = await Promise.all([
    p.fastnum ? propertyRecord(p.fastnum) : null,
    p.fastnum ? nearby(db, p.fastnum).catch(() => null) : null,
    (async () => {
      const linked = plans.find((x) => x.fastnum && x.fastnum === p.fastnum);
      return linked ? planForecast(db, user.userId, linked.plan_id) : null;
    })(),
    personalEstimate(p.fastnum, c, inputs, today),
  ]);
  // The user's own estimate (corrections, exclusions) when it differs from
  // the shared one (D40); the assumptions are shown on top, apart.
  const ownEstimate = personal?.personal ? personal.estimate : null;
  const mainCentral = ownEstimate?.result?.central ?? p.estimate;
  const latest = record?.valuations.at(-1);
  const points =
    record?.valuations
      .filter((v) => v.available && v.model === latest?.model)
      .map((v) => ({
        on: v.on,
        central: v.central!,
        low: v.low!,
        high: v.high!,
      })) ?? [];
  const asking =
    p.listing_status === "active" || p.listing_status === "reserved"
      ? p.listing_price
      : null;
  const share = (p.ownership_pct ?? 100) / 100;
  const change =
    mainCentral !== null && p.purchase_price !== null
      ? mainCentral - p.purchase_price
      : null;
  const related = notes.filter(
    (n) => p.fastnum && n.url === `/eign/${p.fastnum}`,
  );
  const area = c.area_m2 ?? p.area_m2;
  const built = c.built_year ?? p.built_year;
  const type = c.property_type ?? p.property_type;
  const corrected = (Object.keys(c) as (keyof Corrections)[]).filter(
    (k) => k !== "note",
  );
  const verdmat =
    p.fastnum &&
    `/verdmat?${new URLSearchParams({
      property: p.fastnum,
      ...(c.area_m2 ? { area: String(c.area_m2) } : {}),
      ...(c.rooms ? { rooms: String(c.rooms) } : {}),
      ...(c.built_year ? { built: String(c.built_year) } : {}),
      ...(c.property_type === "apartment" || c.property_type === "house"
        ? { type: c.property_type }
        : {}),
      // Saved exclusions and assumptions open with it (D40).
      ...(inputs.exclude.length ? { exclude: inputs.exclude.join(",") } : {}),
      ...(Object.keys(inputs.assumptions).length
        ? { forsendur: assumptionsParam(inputs.assumptions) }
        : {}),
    })}`;

  return (
    <main id="main" className={`${styles.page} ${own.sections}`}>
      <span className="eyebrow">
        <Link href="/minar-eignir">MÍNAR EIGNIR</Link> ·{" "}
        {RELATION_LABEL[p.relation].toUpperCase()}
      </span>
      <h1>{p.label ?? p.address ?? p.fastnum}</h1>
      <p>
        {p.address}
        {p.postcode ? `, ${p.postcode}` : ""}
        {p.fastnum && (
          <>
            {" "}
            · fastanúmer {p.fastnum} ·{" "}
            <Link href={`/eign/${p.fastnum}`}>Síða eignarinnar</Link>
          </>
        )}
      </p>

      <h2>Yfirlit</h2>
      <div className={styles.scroll}>
        <table className={styles.table} data-testid="my-property-overview">
          <tbody>
            <tr>
              <th scope="row">Áætlað markaðsverð</th>
              <td className="num">
                {p.estimate !== null ? kr(p.estimate) : "Ekkert mat"}
                {p.estimate_on && <small> ({date(p.estimate_on)})</small>}
              </td>
            </tr>
            {latest?.available && (
              <tr>
                <th scope="row">Verðbil</th>
                <td className="num">
                  {kr(latest.low)}–{kr(latest.high)} · {num(latest.comparables)}{" "}
                  sambærilegar sölur
                </td>
              </tr>
            )}
            {ownEstimate && (
              <tr data-testid="personal-estimate">
                <th scope="row">
                  Þitt mat{" "}
                  <small>
                    (
                    {[
                      corrected.length > 0 && "með þínum leiðréttingum",
                      inputs.exclude.length > 0 &&
                        `án ${num(inputs.exclude.length)} útilokaðra eigna`,
                    ]
                      .filter(Boolean)
                      .join(", ")}
                    )
                  </small>
                </th>
                <td className="num">
                  {ownEstimate.result ? (
                    <>
                      {kr(ownEstimate.result.central)}{" "}
                      <small>
                        ({kr(ownEstimate.result.low)}–
                        {kr(ownEstimate.result.high)} ·{" "}
                        {num(ownEstimate.result.count)} sambærilegar sölur,
                        reiknað núna)
                      </small>
                    </>
                  ) : (
                    `Ekkert mat: ${ownEstimate.reason}`
                  )}
                </td>
              </tr>
            )}
            {personal && personal.assumptions !== 0 && mainCentral !== null && (
              <tr data-testid="assumptions-estimate">
                <th scope="row">
                  Með þínum forsendum um ástand <small>(þín sviðsmynd)</small>
                </th>
                <td className="num">
                  {kr(mainCentral + personal.assumptions)}{" "}
                  <small>
                    ({personal.assumptions > 0 ? "+" : "−"}
                    {kr(Math.abs(personal.assumptions))})
                  </small>
                </td>
              </tr>
            )}
            <tr>
              <th scope="row">Fasteignamat</th>
              <td className="num">{kr(p.assessment)}</td>
            </tr>
            <tr>
              <th scope="row">Síðasta skráða sala</th>
              <td className="num">
                {p.last_sale_date
                  ? `${kr(p.last_sale_price)} (${date(p.last_sale_date)})`
                  : "—"}
              </td>
            </tr>
            {asking !== null && (
              <tr>
                <th scope="row">Ásett verð</th>
                <td className="num">
                  {kr(asking)}
                  {p.estimate !== null &&
                    asking !== null &&
                    ` · ${askingGap(asking, p.estimate)}`}
                </td>
              </tr>
            )}
            <tr>
              <th scope="row">Kaupverð</th>
              <td className="num">
                {p.purchase_price !== null
                  ? `${kr(p.purchase_price)}${p.purchase_date ? ` (${date(p.purchase_date)})` : ""}`
                  : "Ekki skráð"}
              </td>
            </tr>
            {change !== null && (
              <tr>
                <th scope="row">Áætluð nafnverðsbreyting</th>
                <td className="num">
                  {change >= 0 ? "+" : "−"}
                  {kr(Math.abs(change))} (
                  {percent((change / p.purchase_price!) * 100)})
                  {share < 1 &&
                    ` · þinn hlutur ${numberIS(share * 100, 2)}%: ${change >= 0 ? "+" : "−"}${kr(Math.abs(change * share))}`}
                  {ownEstimate?.result && <small> (miðað við þitt mat)</small>}
                </td>
              </tr>
            )}
            <tr>
              <th scope="row">Eiginleikar</th>
              <td className="num">
                {TYPE[type ?? ""] ?? "Tegund óþekkt"} · {sqm(area)} ·{" "}
                {built ? `byggt ${built}` : "byggingarár óþekkt"}
                {corrected.length > 0 && (
                  <small> (með þínum leiðréttingum)</small>
                )}
              </td>
            </tr>
            {(totals.spent > 0 || totals.planned > 0) && (
              <tr>
                <th scope="row">Þínar skráningar</th>
                <td className="num">
                  {totals.spent > 0 && `${kr(totals.spent)} í framkvæmdir`}
                  {totals.spent > 0 && totals.planned > 0 && " · "}
                  {totals.planned > 0 &&
                    `${kr(totals.planned)} í fyrirhuguð verk`}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p>
        Áætlað verð er reiknað úr þinglýstum sölum, ekki löggilt verðmat.
        Nafnverðsbreyting er án verðbólgu, kostnaðar og endurbóta.{" "}
        {verdmat && (
          <Link className="primary-link" href={verdmat}>
            Skoða verðmatið
            {hasInputs(inputs)
              ? " með þínum forsendum"
              : corrected.length
                ? " með þínum leiðréttingum"
                : ""}{" "}
            →
          </Link>
        )}
      </p>

      {personal && (
        <>
          <h2 id="forsendur">Þínar forsendur í verðmati</h2>
          <p>
            Hér geturðu útilokað sölur sem eiga ekki við (t.d. óvenjulegt ástand
            eða tengda aðila) og skráð þína eigin áætlun um áhrif ástands. Það
            er aðeins þitt: sameiginlega matið og verðmatssagan breytast ekki.
            Við gefum engar upphæðir fyrirfram, því við höfum ekki fundið
            tölfræðilega studda verðleiðréttingu fyrir endurbætur.
          </p>
          <h3>Þín áætlun um ástand</h3>
          <AssumptionsForm
            property={id}
            fields={ASSUMPTIONS.map((a) => ({
              key: a.key,
              label: a.label,
              value:
                inputs.assumptions[a.key] === undefined
                  ? ""
                  : numberIS(inputs.assumptions[a.key]! / 1e6, 2).replace(
                      /^-/u,
                      "−",
                    ),
            }))}
          />
          <h3>Sambærilegar sölur í matinu</h3>
          {personal.comparables.length === 0 &&
          personal.excluded.length === 0 ? (
            <p>
              {personal.estimate.reason ?? "Engar sambærilegar sölur fundust."}
            </p>
          ) : (
            <ExclusionsForm
              property={id}
              excluded={personal.excluded}
              comparables={personal.comparables.map((x) => ({
                key: x.key,
                address: x.address,
                detail: `${date(x.date)} · ${sqm(x.area)} · ${kr(x.price)}`,
                weight: `${numberIS(x.weight * 100, 1)}%`,
              }))}
            />
          )}
        </>
      )}

      <h2>Verðmatssaga</h2>
      {points.length ? (
        <ValuationChart
          points={points}
          asking={asking}
          purchase={p.purchase_price}
        />
      ) : (
        <p>
          Engin verðmatssaga enn. Matið er reiknað daglega fyrir eignir á
          listanum þegar nógu margar sambærilegar sölur finnast.
        </p>
      )}

      <h2>Viðhald</h2>
      {!plan ? (
        <p>
          Engin viðhaldsáætlun tengd eigninni.{" "}
          {p.fastnum && (
            <Link
              className="primary-link"
              href={`/vidhald?fastnum=${p.fastnum}`}
            >
              Gera viðhaldsáætlun
            </Link>
          )}
        </p>
      ) : "error" in plan ? (
        <p>
          <Link className="primary-link" href={`/vidhald?plan=${plan.id}`}>
            {plan.name}
          </Link>
          : spá ekki tiltæk ({plan.error})
        </p>
      ) : (
        <div data-testid="plan-forecast">
          <p>
            <Link className="primary-link" href={`/vidhald?plan=${plan.id}`}>
              {plan.name}
            </Link>{" "}
            ({plan.scenario}): áætlaður kostnaður hússins næstu 5 ár{" "}
            <strong>{kr(plan.five)}</strong>, næstu 10 ár {kr(plan.ten)}
            {plan.incomplete > 0 &&
              ` · ${plan.incomplete} verk án verðs eða tímasetningar`}
            .
          </p>
          {plan.upcoming.length > 0 && (
            <ul>
              {plan.upcoming.map((u) => (
                <li key={u.period}>
                  Frá {u.period}: {kr(u.cost)} ·{" "}
                  {[...new Set(u.labels)].join(", ")}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <h2>Framkvæmdir, kostnaður, skoðanir og tilboð</h2>
      {record && record.renovations.length > 0 && (
        <>
          <p>Úr auglýsingum og öðrum heimildum:</p>
          <ul>
            {record.renovations.map((r, i) => (
              <li key={i}>
                {COMPONENT[r.component as keyof typeof COMPONENT] ??
                  r.component}
                : {ACTION[r.action as keyof typeof ACTION] ?? r.action}
                {r.yearFrom ? ` · ${r.yearTo ?? r.yearFrom}` : ""}
                {r.verification === "verified" ? " · staðfest" : " · óstaðfest"}
              </li>
            ))}
          </ul>
        </>
      )}
      {mine.length === 0 ? (
        <p>Engar færslur. Skráðu framkvæmdir, kostnað, skoðanir eða tilboð.</p>
      ) : (
        <div className={styles.scroll}>
          <table className={styles.table} data-testid="records">
            <thead>
              <tr>
                <th>Dags.</th>
                <th>Tegund</th>
                <th>Lýsing</th>
                <th className="num">Upphæð</th>
                <th>Staða</th>
                <th>Skjöl</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {mine.map((r) => (
                <tr key={r.record_id}>
                  <td>{r.happened_on ? date(r.happened_on) : "—"}</td>
                  <td>{RECORD_KINDS[r.kind]}</td>
                  <td>
                    {r.title}
                    {r.component ? ` · ${r.component}` : ""}
                    {r.contractor ? (
                      <>
                        <br />
                        <small>{r.contractor}</small>
                      </>
                    ) : null}
                    {r.notes ? (
                      <>
                        <br />
                        <small>{r.notes}</small>
                      </>
                    ) : null}
                  </td>
                  <td className="num">{kr(r.amount_isk)}</td>
                  <td>{r.status ? RECORD_STATUS[r.status] : "—"}</td>
                  <td>
                    {docs
                      .filter((d) => d.record_id === r.record_id)
                      .map((d) => (
                        <a
                          key={d.document_id}
                          href={`/api/minar-eignir/skjol/${d.document_id}`}
                        >
                          {d.file_name}{" "}
                        </a>
                      ))}
                  </td>
                  <td>
                    <form action={deleteRecordAction}>
                      <input type="hidden" name="id" value={r.record_id} />
                      <button className={styles.small}>Eyða</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {quotes.length > 0 && (
        <>
          <h3>Samanburður tilboða</h3>
          <p className="micro">
            Tilboð í sama byggingarhluta (eða með sama heiti) hlið við hlið.
            Munur er reiknaður frá lægsta opna tilboði; hafnað tilboð telst ekki
            lægst. Berðu saman umfang og skilmála, ekki aðeins verð.
          </p>
          {quotes.map((g) => (
            <div className={styles.scroll} key={g.key}>
              <table className={styles.table} data-testid="quote-comparison">
                <caption style={{ textAlign: "left", fontWeight: 600 }}>
                  {g.label} · {g.quotes.length} tilboð
                </caption>
                <thead>
                  <tr>
                    <th>Verktaki</th>
                    <th>Dags.</th>
                    <th className="num">Upphæð</th>
                    <th className="num">Munur frá lægsta</th>
                    <th>Staða</th>
                  </tr>
                </thead>
                <tbody>
                  {g.quotes.map(({ row, diff, diffPct }) => (
                    <tr key={row.record_id}>
                      <td>
                        {row.contractor ?? row.title}
                        {row.notes ? (
                          <>
                            <br />
                            <small>{row.notes}</small>
                          </>
                        ) : null}
                      </td>
                      <td>{row.happened_on ? date(row.happened_on) : "—"}</td>
                      <td className="num">{kr(row.amount_isk)}</td>
                      <td className="num">
                        {diff === null
                          ? "—"
                          : diff === 0
                            ? row.status === "declined"
                              ? "jafnt lægsta"
                              : "lægst"
                            : `${diff > 0 ? "+" : "−"}${num(Math.abs(diff))} kr. (${percent(diffPct)})`}
                      </td>
                      <td>{row.status ? RECORD_STATUS[row.status] : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </>
      )}
      <AddRecordForm property={id} />

      <h2>Skjöl</h2>
      {docs.length === 0 ? (
        <p>
          Engin skjöl. Hér geturðu geymt ástandsskýrslur, tilboð, reikninga og
          myndir.
        </p>
      ) : (
        <div className={styles.scroll}>
          <table className={styles.table} data-testid="documents">
            <thead>
              <tr>
                <th>Skjal</th>
                <th>Tegund</th>
                <th className="num">Stærð</th>
                <th>Hlaðið upp</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {docs.map((d) => (
                <tr key={d.document_id}>
                  <td>
                    <a href={`/api/minar-eignir/skjol/${d.document_id}`}>
                      {d.file_name}
                    </a>
                    {d.description ? (
                      <>
                        <br />
                        <small>{d.description}</small>
                      </>
                    ) : null}
                  </td>
                  <td>{DOCUMENT_TYPES[d.content_type] ?? d.content_type}</td>
                  <td className="num">{size(d.size_bytes)}</td>
                  <td>{dateTime(d.created_at)}</td>
                  <td>
                    <form action={deleteDocumentAction}>
                      <input type="hidden" name="id" value={d.document_id} />
                      <button className={styles.small}>Eyða</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <UploadForm
        property={id}
        records={mine.map((r) => ({ id: r.record_id, title: r.title }))}
      />

      <h2>Leiðréttingar á skráðum upplýsingum</h2>
      <p>
        Ef stærð, herbergjafjöldi, byggingarár eða tegund er röng í opinberu
        skránni geturðu skráð rétt gildi hér. Það breytir engu í sameiginlegum
        gögnum en er notað á þessari síðu og í verðmati sem þú opnar héðan.
      </p>
      {corrected.length > 0 && (
        <p data-testid="corrections-summary">
          {corrected
            .map((k) => {
              const v = c[k];
              return `${CORRECTION_LABEL[k]}: ${k === "property_type" ? TYPE[String(v)] : String(v).replace(".", ",")}`;
            })
            .join(" · ")}
          {c.note ? ` (${c.note})` : ""}
        </p>
      )}
      <CorrectionsForm
        property={id}
        register={{
          area_m2: p.area_m2,
          rooms: p.rooms,
          built_year: p.built_year,
          property_type: p.property_type,
        }}
        corrections={c}
      />

      <h2>Í nágrenninu</h2>
      {!around ? (
        <p>Nágrenni er aðeins sýnt fyrir eignir með fastanúmeri.</p>
      ) : !around.located ? (
        <p>
          Staðfang eignarinnar hefur ekki einn viðurkenndan hnitpunkt, svo
          nágrenni er ekki reiknað.
        </p>
      ) : (
        <>
          <h3>
            Nýlegar sölur innan {num(NEARBY_RADIUS_M)} m{" "}
            <small>síðustu {NEARBY_MONTHS} mánuði, þinglýst kaupverð</small>
          </h3>
          {around.sales.length === 0 ? (
            <p>Engar nothæfar sölur fundust.</p>
          ) : (
            <div className={styles.scroll}>
              <table className={styles.table} data-testid="nearby-sales">
                <thead>
                  <tr>
                    <th>Eign</th>
                    <th>Kaupsamningur</th>
                    <th className="num">Kaupverð</th>
                    <th className="num">Stærð</th>
                    <th className="num">Kr./m²</th>
                    <th className="num">Fjarlægð</th>
                  </tr>
                </thead>
                <tbody>
                  {around.sales.map((s) => (
                    <tr key={`${s.faerslunumer}-${s.fastnum}`}>
                      <td>
                        <Link href={`/eign/${s.fastnum}`}>{s.address}</Link>
                      </td>
                      <td>{date(s.contract_date)}</td>
                      <td className="num">{kr(s.price_isk)}</td>
                      <td className="num">{sqm(s.area_m2)}</td>
                      <td className="num">
                        {s.area_m2 ? num(s.price_isk / s.area_m2) : "—"}
                      </td>
                      <td className="num">{num(s.distance_m)} m</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <h3>
            Í auglýsingu innan {num(NEARBY_RADIUS_M)} m{" "}
            <small>ásett verð, ekki kaupverð</small>
          </h3>
          {around.listings.length === 0 ? (
            <p>Engar virkar auglýsingar í nágrenninu.</p>
          ) : (
            <div className={styles.scroll}>
              <table className={styles.table} data-testid="nearby-listings">
                <thead>
                  <tr>
                    <th>Eign</th>
                    <th>Staða</th>
                    <th className="num">Ásett verð</th>
                    <th className="num">Stærð</th>
                    <th>Fyrst séð</th>
                    <th className="num">Fjarlægð</th>
                  </tr>
                </thead>
                <tbody>
                  {around.listings.map((l) => (
                    <tr key={l.listing_id}>
                      <td>
                        {l.fastnum ? (
                          <Link href={`/eign/${l.fastnum}`}>{l.address}</Link>
                        ) : l.url ? (
                          <a href={l.url} rel="noreferrer nofollow">
                            {l.address}
                          </a>
                        ) : (
                          l.address
                        )}
                      </td>
                      <td>{LISTING[l.status] ?? l.status}</td>
                      <td className="num">{kr(l.current_price)}</td>
                      <td className="num">{sqm(l.area_m2)}</td>
                      <td>{date(l.first_seen_at)}</td>
                      <td className="num">{num(l.distance_m)} m</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      <h2>Tilkynningar um eignina</h2>
      {related.length === 0 ? (
        <p>Engar tilkynningar enn.</p>
      ) : (
        <ul>
          {related.slice(0, 20).map((n) => (
            <li key={n.notification_id}>
              {dateTime(n.event_at)}: {n.title}. {n.body}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
