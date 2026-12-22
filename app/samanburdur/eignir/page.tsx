// Property comparison (MASTER_PROMPT §16, D26): up to five properties side by
// side — asking price, estimated market value, last sale, price per m²,
// size, construction year, rooms, type, assessment, renovation history,
// maintenance, price development, days on market and reductions — and the
// user's ownership cost comparison. Signed-in only; saved comparisons are
// private to their owner.
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import styles from "@/components/admin.module.css";
import own from "@/components/property-compare.module.css";
import { askingGap } from "@/components/property-db-sections";
import {
  PropertyCompareCosts,
  type CostColumn,
} from "@/components/property-compare-costs";
import { estimate } from "@/lib/analytics";
import { listPlans, planForecast } from "@/lib/app/maintenance";
import {
  compareUnits,
  getComparison,
  listComparisons,
} from "@/lib/app/property-compare";
import { listRecords, recordTotals } from "@/lib/app/records";
import { myProperties, RELATION_LABEL } from "@/lib/app/user-data";
import { requireUser } from "@/lib/auth/session";
import { databaseConfigured, getPool } from "@/lib/db/pool";
import { date, num, numberIS, percent, sqm } from "@/lib/format";
import { lookupHistory } from "@/lib/history-lookup";
import { cpiIndex, timeIndexFor } from "@/lib/index-series";
import { COMPONENT } from "@/lib/listing-renovations";
import {
  annualRate,
  marks,
  MAX_COMPARE,
  parseCompareIds,
  type Mark,
} from "@/lib/property-compare";
import { propertyRecord } from "@/lib/property-db";
import { getSnapshot } from "@/lib/server";
import { blendEstimate } from "@/lib/valuation/blend";
import { subjectFor, unitRows } from "@/lib/valuation/jobs";
import { currentModel } from "@/lib/valuation/model-store";
import { deleteComparisonAction } from "./actions";

export const metadata: Metadata = {
  title: "Samanburður eigna",
  robots: { index: false },
};

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const TYPE: Record<string, string> = {
  apartment: "Íbúð í fjölbýli",
  house: "Sérbýli",
  other: "Annað",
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
const kr = (n: number | null | undefined) =>
  n == null ? "—" : `${num(n)} kr.`;
// A stored estimate older than this is recalculated for the page.
const FRESH_DAYS = 35;
const MARK_LABEL = { low: "lægst", high: "hæst" } as const;

type Estimated = {
  central: number;
  low: number;
  high: number;
  on: string;
  source: "stored" | "computed" | "corrected";
} | null;

// Latest available stored estimate if recent; otherwise the same estimate as
// /verdmat on the file snapshot, with the user's corrections of the register
// facts when they have any (§8.4).
async function estimateFor(
  fastnum: string,
  record: Awaited<ReturnType<typeof propertyRecord>>,
  unit: Awaited<ReturnType<typeof unitRows>>[number] | undefined,
  corrections: Record<string, unknown> | null,
  today: string,
): Promise<{ value: Estimated; reason: string | null }> {
  const corrected =
    corrections &&
    ["area_m2", "rooms", "built_year", "property_type"].some(
      (k) => corrections[k] != null,
    );
  if (!corrected) {
    const latest = record?.valuations.filter((v) => v.available).at(-1);
    if (
      latest &&
      (Date.parse(today) - Date.parse(latest.on)) / 86_400_000 <= FRESH_DAYS
    )
      return {
        value: {
          central: latest.central!,
          low: latest.low!,
          high: latest.high!,
          on: latest.on,
          source: "stored",
        },
        reason: null,
      };
  }
  if (!unit) return { value: null, reason: "Utan vaktaðra póstnúmera" };
  const c = corrections ?? {};
  const s = subjectFor(
    {
      ...unit,
      area_m2: (c.area_m2 as number | undefined) ?? unit.area_m2,
      rooms: (c.rooms as number | undefined) ?? unit.rooms,
      built_year: (c.built_year as number | undefined) ?? unit.built_year,
      property_type:
        (c.property_type as string | undefined) ?? unit.property_type,
      bundle_only: c.area_m2 ? false : unit.bundle_only,
    },
    Number(today.slice(0, 4)),
  );
  if ("reason" in s) return { value: null, reason: s.reason };
  try {
    const { rows } = await getSnapshot();
    const { fastnum: propertyId, ...subject } = s.subject;
    const timeIndex = await timeIndexFor(subject.type);
    // Blended with the trained trees like /verdmat (D36).
    const e = blendEstimate(
      estimate(rows, { ...subject, propertyId }, today, { timeIndex }),
      subject,
      {
        model: await currentModel(),
        timeIndex,
        point:
          unit.lon != null && unit.lat != null
            ? { lon: Number(unit.lon), lat: Number(unit.lat) }
            : null,
        asOf: today,
      },
    );
    if (!e.available)
      return { value: null, reason: "Of fáar sambærilegar sölur" };
    return {
      value: {
        central: Math.round(e.central),
        low: Math.round(e.low),
        high: Math.round(e.high),
        on: today,
        source: corrected ? "corrected" : "computed",
      },
      reason: null,
    };
  } catch {
    return { value: null, reason: "Söluskrá ekki tiltæk" };
  }
}

// Change since the previous comparable registered sale (nominal and in
// today's money with the CPI), from the sales history.
async function development(fastnum: string) {
  const h = await lookupHistory(fastnum).catch(() => null);
  if (!h) return null;
  const step = h.steps.find((s) => s.previous);
  if (!step?.previous) return { sales: h.sales.length, change: null };
  const p = step.previous;
  const before = step.sale.price - p.change;
  const cpi = await cpiIndex();
  const at = (d: string) => cpi?.get(d.slice(0, 7));
  const cpiFrom = at(p.date),
    cpiTo = at(step.sale.date);
  const real =
    cpiFrom && cpiTo
      ? annualRate(before / cpiFrom, step.sale.price / cpiTo, p.years)
      : null;
  return {
    sales: h.sales.length,
    change: {
      from: p.date,
      to: step.sale.date,
      percent: p.percent,
      years: p.years,
      nominal: annualRate(before, step.sale.price, p.years),
      real,
      uncertain: p.uncertain,
    },
  };
}

function Marked({ mark, children }: { mark: Mark; children: React.ReactNode }) {
  return (
    <>
      {children}
      {mark && <small className={own.tag}>{MARK_LABEL[mark]}</small>}
    </>
  );
}

export default async function PropertyComparisonPage({ searchParams }: Props) {
  await connection(); // per request, also in a build without DATABASE_URL
  if (!databaseConfigured())
    return (
      <main id="main" className={styles.page}>
        <h1>Samanburður eigna</h1>
        <p className="notice">
          Samanburður eigna þarf gagnagrunn og er ekki virkur á þessari
          uppsetningu.
        </p>
      </main>
    );
  const sp = await searchParams;
  const qs = new URLSearchParams(
    Object.entries(sp).flatMap(([k, v]) =>
      (Array.isArray(v) ? v : v ? [v] : []).map((x) => [k, x]),
    ),
  ).toString();
  const user = await requireUser(`/samanburdur/eignir${qs ? `?${qs}` : ""}`);
  const db = getPool();
  const rawC = typeof sp.c === "string" ? sp.c : "";
  const saved = /^\d{1,12}$/u.test(rawC)
    ? await getComparison(db, user.userId, Number(rawC))
    : null;
  if (rawC && !saved) notFound();
  const parsed = sp.f ? parseCompareIds(sp.f) : { ids: saved?.fastnums ?? [] };
  const ids = "ids" in parsed ? parsed.ids : [];
  const [props, comparisons, plans, records, units, subjects] =
    await Promise.all([
      myProperties(db, user.userId),
      listComparisons(db, user.userId),
      listPlans(db, user.userId),
      listRecords(db, user.userId),
      compareUnits(db, ids),
      unitRows(db, ids),
    ]);
  const missing = ids.filter((f) => !units.some((u) => u.fastnum === f));
  const today = new Date().toISOString().slice(0, 10);

  const columns = await Promise.all(
    units.map(async (u) => {
      const mine = props.find((p) => p.fastnum === u.fastnum) ?? null;
      const linked = plans.find((x) => x.fastnum === u.fastnum);
      const [record, plan, history] = await Promise.all([
        propertyRecord(u.fastnum),
        linked ? planForecast(db, user.userId, linked.plan_id) : null,
        development(u.fastnum),
      ]);
      const est = await estimateFor(
        u.fastnum,
        record,
        subjects.find((s) => s.fastnum === u.fastnum),
        mine?.corrections ?? null,
        today,
      );
      const c = mine?.corrections ?? {};
      const renovations = record?.renovations ?? [];
      const years = renovations
        .map((r) => r.yearTo ?? r.yearFrom)
        .filter((y): y is number => y !== null);
      const planned = mine
        ? recordTotals(
            records.records.filter(
              (r) => r.user_property_id === mine.user_property_id,
            ),
          ).planned
        : 0;
      return {
        u,
        mine,
        area: c.area_m2 ?? u.area_m2,
        rooms: c.rooms ?? u.rooms,
        built: c.built_year ?? u.built_year,
        type: c.property_type ?? u.property_type,
        corrected: Boolean(
          c.area_m2 || c.rooms || c.built_year || c.property_type,
        ),
        est,
        plan,
        history,
        renovations: {
          count: renovations.length,
          latest: years.length ? Math.max(...years) : null,
          components: [
            ...new Set(
              renovations.map(
                (r) =>
                  COMPONENT[r.component as keyof typeof COMPONENT] ??
                  r.component,
              ),
            ),
          ].slice(0, 4),
        },
        planned,
        lastPpm:
          u.last_sale_price && !u.last_sale_bundle && u.area_m2
            ? u.last_sale_price / u.area_m2
            : null,
      };
    }),
  );

  const m = {
    asking: marks(
      columns.map((c) => c.u.asking_price),
      { share: 0.05 },
    ),
    askingPpm: marks(
      columns.map((c) => c.u.asking_ppm),
      { share: 0.1 },
    ),
    estimate: marks(
      columns.map((c) => c.est.value?.central ?? null),
      { share: 0.05 },
    ),
    area: marks(
      columns.map((c) => c.area),
      { share: 0.15 },
    ),
    built: marks(
      columns.map((c) => c.built),
      { absolute: 10 },
    ),
    lastPpm: marks(
      columns.map((c) => c.lastPpm),
      { share: 0.1 },
    ),
    days: marks(
      columns.map((c) => c.u.days_on_market),
      { absolute: 30 },
    ),
  };
  const cls = (mark: Mark) => (mark ? `num ${own[mark]}` : "num");

  const costColumns: CostColumn[] = columns.map((c) => {
    const onePlan =
      c.plan && !("error" in c.plan) && c.plan.units === 1 ? c.plan : null;
    return {
      fastnum: c.u.fastnum,
      label: c.mine?.label ?? c.u.address ?? c.u.fastnum,
      offer: c.u.asking_price ?? c.est.value?.central ?? null,
      offerSource: c.u.asking_price
        ? "Upphafsgildi: ásett verð"
        : c.est.value
          ? "Upphafsgildi: áætlað markaðsverð"
          : null,
      five: onePlan ? onePlan.five : null,
      ten: onePlan ? onePlan.ten : null,
      maintenanceSource: onePlan
        ? `Úr viðhaldsáætlun „${onePlan.name}“`
        : c.plan && !("error" in c.plan)
          ? `Áætlun fyrir ${c.plan.units} íbúðir: sláðu inn þinn hlut`
          : null,
    };
  });

  const choices = props.filter((p) => p.fastnum);
  return (
    <main id="main" className={styles.page}>
      <span className="eyebrow">
        <Link href="/minar-eignir">MÍNAR EIGNIR</Link> · SAMANBURÐUR
      </span>
      <h1>{saved ? saved.name : "Samanburður eigna"}</h1>
      <p>
        Berðu saman allt að {MAX_COMPARE} eignir hlið við hlið. Ásett verð kemur
        úr auglýsingum, söluverð úr kaupskrá HMS og fasteignamat úr
        fasteignaskrá; áætlað markaðsverð er reiknað úr þinglýstum sölum, ekki
        löggilt verðmat. Til að bera saman svæði, sjá{" "}
        <Link href="/samanburdur">samanburð svæða</Link>.
      </p>

      <form method="get" className={styles.card} data-testid="compare-picker">
        <h2>Veldu eignir</h2>
        {choices.length > 0 && (
          <div className={own.picker}>
            {choices.map((p) => (
              <label key={p.user_property_id}>
                <input
                  type="checkbox"
                  name="f"
                  value={p.fastnum!}
                  defaultChecked={ids.includes(p.fastnum!)}
                />
                <span>
                  {p.label ?? p.address ?? p.fastnum}{" "}
                  <small>
                    {p.fastnum} · {RELATION_LABEL[p.relation]}
                  </small>
                </span>
              </label>
            ))}
          </div>
        )}
        <p className={styles.inline} style={{ flexWrap: "wrap" }}>
          <label>
            Fastanúmer annarra eigna{" "}
            <input
              name="f"
              placeholder="2031234, 2031235"
              size={22}
              defaultValue={ids
                .filter((f) => !choices.some((p) => p.fastnum === f))
                .join(", ")}
            />
          </label>
          <button className={styles.small}>Bera saman</button>
        </p>
        <small>
          Eignir í Mínum eignum má haka við; aðrar eignir með fastanúmeri (af
          síðu eignarinnar). Hlekkinn á samanburðinn má senda öðrum notendum
          kerfisins; vistaðar forsendur fylgja ekki.
        </small>
        {"error" in parsed && (
          <p className={styles.error} role="alert">
            {parsed.error}
          </p>
        )}
        {missing.length > 0 && (
          <p className={styles.error} role="alert">
            Fannst ekki í kaupskrá: {missing.join(", ")}
          </p>
        )}
      </form>

      {comparisons.length > 0 && (
        <details>
          <summary>Vistaðir samanburðir ({comparisons.length})</summary>
          <ul data-testid="saved-comparisons">
            {comparisons.map((s) => (
              <li key={s.comparison_id}>
                <Link href={`/samanburdur/eignir?c=${s.comparison_id}`}>
                  {s.name}
                </Link>{" "}
                <small>
                  {s.fastnums.length} eignir · breytt{" "}
                  {date(String(s.updated_at))}
                </small>{" "}
                <form action={deleteComparisonAction} className={styles.inline}>
                  <input type="hidden" name="id" value={s.comparison_id} />
                  <button className={styles.small}>Eyða</button>
                </form>
              </li>
            ))}
          </ul>
        </details>
      )}

      {columns.length === 0 ? (
        <p className="notice">
          Veldu eignir til að bera saman. Eignir bætast í listann með „Fylgjast
          með“ á síðu eignar eða í{" "}
          <Link href="/minar-eignir">Mínum eignum</Link> (tengsl „Til
          samanburðar“).
        </p>
      ) : (
        <>
          <h2>Eignirnar</h2>
          <p className={own.legend}>
            Merkt er lægsta og hæsta gildi þar sem munurinn er marktækur (5 % í
            verði, 10 % í fermetraverði, 15 % í stærð, 10 ár í byggingarári, 30
            dagar á markaði). Lægra er ekki endilega betra.
          </p>
          <div className={styles.scroll}>
            <table
              className={`${styles.table} ${own.table}`}
              data-testid="compare-table"
            >
              <thead>
                <tr>
                  <th scope="col">Eign</th>
                  {columns.map((c) => (
                    <th key={c.u.fastnum} scope="col">
                      <Link href={`/eign/${c.u.fastnum}`}>
                        {c.mine?.label ?? c.u.address ?? c.u.fastnum}
                      </Link>
                      <br />
                      <small>
                        {c.u.address}
                        {c.u.postcode ? `, ${c.u.postcode}` : ""} ·{" "}
                        {c.u.fastnum}
                      </small>
                      {c.mine && (
                        <>
                          <br />
                          <Link
                            href={`/minar-eignir/${c.mine.user_property_id}`}
                          >
                            <small>{RELATION_LABEL[c.mine.relation]} →</small>
                          </Link>
                        </>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Ásett verð</th>
                  {columns.map((c, i) => (
                    <td key={c.u.fastnum} className={cls(m.asking[i])}>
                      <Marked mark={m.asking[i]}>
                        {c.u.asking_price ? (
                          kr(c.u.asking_price)
                        ) : (
                          <small>
                            {c.u.listing_status === "active" ||
                            c.u.listing_status === "reserved"
                              ? `${LISTING[c.u.listing_status]}, verð ekki gefið`
                              : c.u.listing_status
                                ? (LISTING[c.u.listing_status] ??
                                  c.u.listing_status)
                                : "Ekki í auglýsingu"}
                          </small>
                        )}
                      </Marked>
                      {c.u.asking_price &&
                        c.u.listing_status === "reserved" && (
                          <>
                            <br />
                            <small>Frátekin</small>
                          </>
                        )}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Ásett verð á m²</th>
                  {columns.map((c, i) => (
                    <td key={c.u.fastnum} className={cls(m.askingPpm[i])}>
                      <Marked mark={m.askingPpm[i]}>
                        {c.u.asking_ppm ? kr(c.u.asking_ppm) : "—"}
                      </Marked>
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Áætlað markaðsverð</th>
                  {columns.map((c, i) => (
                    <td
                      key={c.u.fastnum}
                      className={cls(m.estimate[i])}
                      data-testid={`estimate-${c.u.fastnum}`}
                    >
                      {c.est.value ? (
                        <>
                          <Marked mark={m.estimate[i]}>
                            {kr(c.est.value.central)}
                          </Marked>
                          <br />
                          <small>
                            bil {num(c.est.value.low)}–{num(c.est.value.high)}{" "}
                            kr. ·{" "}
                            {c.est.value.source === "stored"
                              ? `reiknað ${date(c.est.value.on)}`
                              : c.est.value.source === "corrected"
                                ? "með þínum leiðréttingum"
                                : "reiknað núna"}
                          </small>
                          {c.u.asking_price && (
                            <>
                              <br />
                              <small>
                                Ásett verð{" "}
                                {askingGap(
                                  c.u.asking_price,
                                  c.est.value.central,
                                )}
                              </small>
                            </>
                          )}
                        </>
                      ) : (
                        <small>Ekkert mat: {c.est.reason}</small>
                      )}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Fasteignamat</th>
                  {columns.map((c) => (
                    <td key={c.u.fastnum} className="num">
                      {kr(c.u.assessment)}
                      {c.u.assessment_planned && (
                        <>
                          <br />
                          <small>fyrirhugað {kr(c.u.assessment_planned)}</small>
                        </>
                      )}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Síðasta sala</th>
                  {columns.map((c) => (
                    <td key={c.u.fastnum} className="num">
                      {c.u.last_sale_date ? (
                        <>
                          {kr(c.u.last_sale_price)}
                          <br />
                          <small>
                            {date(c.u.last_sale_date)}
                            {c.u.last_sale_bundle &&
                              " · samningur um fleiri eignir"}
                          </small>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Söluverð á m² (síðasta sala)</th>
                  {columns.map((c, i) => (
                    <td key={c.u.fastnum} className={cls(m.lastPpm[i])}>
                      <Marked mark={m.lastPpm[i]}>
                        {c.lastPpm ? kr(Math.round(c.lastPpm)) : "—"}
                      </Marked>
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Verðþróun</th>
                  {columns.map((c) => (
                    <td key={c.u.fastnum}>
                      {!c.history ? (
                        "—"
                      ) : !c.history.change ? (
                        <small>
                          {c.history.sales <= 1
                            ? "Ein skráð sala"
                            : "Engin sambærileg fyrri sala"}
                        </small>
                      ) : (
                        <>
                          {percent(c.history.change.percent)} á{" "}
                          {numberIS(c.history.change.years, 1)} árum
                          <br />
                          <small>
                            {c.history.change.nominal !== null &&
                              `${numberIS(c.history.change.nominal, 1)}% á ári`}
                            {c.history.change.real !== null &&
                              `, ${numberIS(c.history.change.real, 1)}% á ári að raunvirði`}{" "}
                            ({date(c.history.change.from)} →{" "}
                            {date(c.history.change.to)})
                            {c.history.change.uncertain &&
                              " · óviss samanburður"}
                          </small>
                        </>
                      )}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Stærð</th>
                  {columns.map((c, i) => (
                    <td key={c.u.fastnum} className={cls(m.area[i])}>
                      <Marked mark={m.area[i]}>{sqm(c.area)}</Marked>
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Byggingarár</th>
                  {columns.map((c, i) => (
                    <td key={c.u.fastnum} className={cls(m.built[i])}>
                      <Marked mark={m.built[i]}>{c.built ?? "—"}</Marked>
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">
                    Herbergi / svefnherbergi
                    <br />
                    <small>úr skrá / úr auglýsingu</small>
                  </th>
                  {columns.map((c) => (
                    <td key={c.u.fastnum} className="num">
                      {c.rooms ?? "—"} / {c.u.bedrooms ?? "—"}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Tegund</th>
                  {columns.map((c) => (
                    <td key={c.u.fastnum}>
                      {c.type ? (TYPE[c.type] ?? c.type) : "—"}
                      {c.corrected && (
                        <>
                          <br />
                          <small>með þínum leiðréttingum á skráningu</small>
                        </>
                      )}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Framkvæmdasaga</th>
                  {columns.map((c) => (
                    <td key={c.u.fastnum}>
                      {c.renovations.count === 0 ? (
                        <small>Engar skráðar framkvæmdir</small>
                      ) : (
                        <>
                          {c.renovations.count} skráðar
                          {c.renovations.latest &&
                            `, síðast ${c.renovations.latest}`}
                          <br />
                          <small>{c.renovations.components.join(", ")}</small>
                        </>
                      )}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Áætlað viðhald</th>
                  {columns.map((c) => (
                    <td key={c.u.fastnum}>
                      {!c.plan ? (
                        <small>
                          Engin viðhaldsáætlun ·{" "}
                          <Link href={`/vidhald?fastnum=${c.u.fastnum}`}>
                            gera áætlun
                          </Link>
                        </small>
                      ) : "error" in c.plan ? (
                        <small>
                          <Link href={`/vidhald?plan=${c.plan.id}`}>
                            {c.plan.name}
                          </Link>
                          : {c.plan.error}
                        </small>
                      ) : (
                        <>
                          5 ár {kr(c.plan.five)}
                          <br />
                          10 ár {kr(c.plan.ten)}
                          <br />
                          <small>
                            <Link href={`/vidhald?plan=${c.plan.id}`}>
                              {c.plan.name}
                            </Link>
                            {c.plan.units > 1 &&
                              ` · allt húsið (${c.plan.units} íbúðir)`}
                          </small>
                        </>
                      )}
                      {c.planned > 0 && (
                        <>
                          <br />
                          <small>
                            Fyrirhuguð verk í Mínum eignum: {kr(c.planned)}
                          </small>
                        </>
                      )}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Dagar á markaði</th>
                  {columns.map((c, i) => (
                    <td key={c.u.fastnum} className={cls(m.days[i])}>
                      <Marked mark={m.days[i]}>
                        {c.u.days_on_market === null
                          ? "—"
                          : `${c.u.days_known ? "" : "≥ "}${num(c.u.days_on_market)}`}
                      </Marked>
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Verðlækkanir</th>
                  {columns.map((c) => (
                    <td key={c.u.fastnum} className="num">
                      {c.u.reductions === null
                        ? "—"
                        : c.u.reductions === 0
                          ? "Engar"
                          : `${c.u.reductions} · alls ${kr(c.u.reduced_by)}`}
                      {c.u.original_price &&
                        c.u.asking_price &&
                        c.u.original_price !== c.u.asking_price && (
                          <>
                            <br />
                            <small>upphaflega {kr(c.u.original_price)}</small>
                          </>
                        )}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          <p className="micro">
            Dagar á markaði með „≥“ eru lágmark: eignin var þegar auglýst þegar
            söfnun hófst. Verðþróun ber saman tvær síðustu sambærilegu þinglýstu
            sölur eignarinnar; raunvirði miðast við vísitölu neysluverðs
            (Hagstofa Íslands).
          </p>

          <PropertyCompareCosts
            key={`${saved?.comparison_id ?? "new"}-${ids.join(",")}`}
            columns={costColumns}
            saved={saved?.inputs ?? {}}
            savedId={saved && !sp.f ? saved.comparison_id : null}
            savedName={saved?.name ?? null}
          />
        </>
      )}
    </main>
  );
}
