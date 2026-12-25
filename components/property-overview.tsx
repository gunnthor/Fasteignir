// The overview of the property page (§19 "Yfirlit") and the sections that
// only it feeds: comparable sales, estimated maintenance need and the
// neighbourhood. Server components; facts come from lib/property-overview.ts
// (estimate on the file snapshot, the rest from the database when there is
// one). Advertisement facts and photos are for signed-in users only (D33).
import Link from "next/link";
import { dateTime } from "@/lib/admin/format";
import type { Nearby } from "@/lib/app/nearby";
import { NEARBY_MONTHS, NEARBY_RADIUS_M } from "@/lib/app/nearby";
import { date, num, numberIS, percent, sqm, year } from "@/lib/format";
import type { DescribedHistory } from "@/lib/history";
import { ACTION, COMPONENT } from "@/lib/listing-renovations";
import type { PropertyResult } from "@/lib/properties";
import type { PropertyRecord } from "@/lib/property-db";
import {
  maintenanceLevel,
  topComparables,
  type Headline,
  type OverviewData,
  type PartOutlook,
  type PriceDevelopment,
  type UnitEstimate,
} from "@/lib/property-overview";
import { PriceDevelopmentChart } from "./price-development-chart";
import {
  askingGap,
  currentAssessment,
  visibleRenovations,
  type Viewer,
} from "./property-db-sections";
import { PropertyMapLazy } from "./property-map-lazy";
import type { MapPlace } from "./property-map";
import s from "./property-overview.module.css";

const kr = (n: number | null | undefined) =>
  n == null ? "—" : `${num(n)} kr.`;
// Estimates are shown to the nearest 100 000 kr.: more digits would claim a
// precision the method does not have.
const round = (n: number) => Math.round(n / 1e5) * 1e5;
const TYPE: Record<string, string> = {
  apartment: "Íbúð í fjölbýli",
  house: "Sérbýli",
  other: "Annað",
};
const MONTH = [
  "janúar",
  "febrúar",
  "mars",
  "apríl",
  "maí",
  "júní",
  "júlí",
  "ágúst",
  "september",
  "október",
  "nóvember",
  "desember",
];
const month = (ym: string) =>
  `${MONTH[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const AD_STATUS: Record<string, string> = {
  active: "Í auglýsingu",
  reserved: "Frátekin",
  unavailable: "Sást ekki í síðustu sókn",
  removed: "Ekki lengur auglýst",
  sold_reported: "Seld skv. auglýsanda",
  sold_confirmed: "Sala staðfest í kaupskrá",
  out_of_scope: "Utan vaktaðra póstnúmera",
};
const HISTORY_STATUS = {
  confirmed: "samfelld sölusaga",
  uncertain: "óviss samsvörun milli samninga",
  single: "ein skráð sala",
  none: "engin skráð sala; upplýsingar úr fasteignaskrá Reykjavíkurborgar",
};
export const LEVEL = {
  litil: "Lítil",
  nokkur: "Nokkur",
  mikil: "Mikil",
} as const;
const PART_STATUS: Record<PartOutlook["status"], string> = {
  due: "Kominn á tíma",
  soon: "Innan 5 ára",
  decade: "Innan 10 ára",
  later: "Síðar",
};

type Unit = PropertyResult | null;
export type Report = {
  generatedAt: string;
  latestSale: string;
} | null;

export function Overview({
  fastnum,
  history,
  unit,
  record,
  data,
  headline,
  valuation,
  indexChange,
  development,
  nearby,
  viewer,
  report,
  asOf,
}: {
  fastnum: string;
  history: DescribedHistory;
  unit: Unit;
  record: PropertyRecord | null;
  data: OverviewData | null;
  headline: Headline | null;
  // The estimate computed for the page; its reason when there is none.
  valuation: UnitEstimate | null;
  indexChange: { pct: number; from: string; to: string } | null;
  // The property's sales against the area index (§19 "Price development").
  development: PriceDevelopment | null;
  nearby: Nearby | null;
  viewer: Viewer;
  report: Report;
  asOf: string;
}) {
  const e = headline;
  const latest = history.latest;
  const lastStep = history.steps[0];
  const ad = viewer ? (data?.ad ?? null) : null;
  const onMarket = ad && (ad.status === "active" || ad.status === "reserved");
  const assessment = currentAssessment(record, "fasteignamat");
  const planned = currentAssessment(record, "fasteignamat_fyrirhugad");
  const fire =
    currentAssessment(record, "brunabotamat") ?? ad?.brunabotamat ?? null;
  const parts = data?.parts ?? null;
  const level = parts ? maintenanceLevel(parts) : null;
  const works = record
    ? visibleRenovations(record, viewer)
        .filter(
          (r) =>
            r.stage === "completed" &&
            r.extent !== "partial" &&
            r.action !== "painting" &&
            (r.yearTo ?? r.yearFrom),
        )
        .slice(0, 3)
    : [];
  const type = unit?.type ?? latest?.type;
  const point = nearby?.point ?? data?.point ?? null;
  const places: MapPlace[] = nearby
    ? [
        ...nearby.sales.map((x) => ({
          kind: "sale" as const,
          lon: Number(x.lon),
          lat: Number(x.lat),
          title: x.address,
          detail: `Selt ${date(x.contract_date)} á ${kr(x.price_isk)}${x.area_m2 ? ` · ${sqm(x.area_m2)}` : ""}`,
          href: `/eign/${x.fastnum}`,
        })),
        ...(viewer
          ? nearby.listings.map((x) => ({
              kind: "listing" as const,
              lon: Number(x.lon),
              lat: Number(x.lat),
              title: x.address,
              detail: `Ásett verð ${kr(x.current_price)}${x.area_m2 ? ` · ${sqm(x.area_m2)}` : ""}`,
              href: `/auglysingar/${x.listing_id}`,
            }))
          : []),
      ]
    : [];
  const photo = ad?.image ?? null;

  return (
    <section
      className={`panel ${s.overview}`}
      aria-labelledby="yfirlit"
      data-testid="overview"
    >
      <h2 id="yfirlit" className={s.title}>
        Yfirlit
      </h2>
      <div className={photo || point ? s.layout : undefined}>
        {(photo || point) && (
          <div className={s.media}>
            {photo && ad && (
              <figure className={s.photo}>
                <Link href={`/auglysingar/${ad.listingId}`}>
                  {/* Hotlinked from the advertisement, never copied (D31). */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={photo}
                    alt={`Mynd úr söluauglýsingu: ${history.address}`}
                    referrerPolicy="no-referrer"
                    loading="lazy"
                    data-testid="overview-photo"
                  />
                </Link>
                <figcaption>
                  Úr söluauglýsingu (fasteignir.visir.is)
                  {ad.photos > 1 && (
                    <>
                      {" "}
                      ·{" "}
                      <Link href={`/auglysingar/${ad.listingId}`}>
                        allar {num(ad.photos)} myndirnar
                      </Link>
                    </>
                  )}
                </figcaption>
              </figure>
            )}
            {point && (
              <>
                <PropertyMapLazy
                  point={point}
                  label={history.address}
                  places={places}
                />
                <p className={s.legend}>
                  <span>
                    <i className={s.dotSelf} /> Eignin
                  </span>{" "}
                  <span>
                    <i className={s.dotSale} /> Sölur síðustu {NEARBY_MONTHS}{" "}
                    mánuði innan {num(NEARBY_RADIUS_M)} m
                  </span>
                  {viewer && (
                    <>
                      {" "}
                      <span>
                        <i className={s.dotListing} /> Í auglýsingu
                      </span>
                    </>
                  )}
                </p>
              </>
            )}
          </div>
        )}
        <dl className={s.figures}>
          <div className={s.lead} data-testid="overview-estimate">
            <dt>Áætlað markaðsverð</dt>
            {e ? (
              <dd>
                <strong>{kr(round(e.central))}</strong>
                <small>
                  Bil {kr(round(e.low))}–{kr(round(e.high))}
                  {e.ppm ? ` · ${num(e.ppm)} kr./m²` : ""}
                </small>
                {e.parts && (
                  <small data-testid="overview-methods">
                    Meðaltal tveggja aðferða: sambærilegar sölur{" "}
                    {kr(round(e.parts.comparables))}, verðlíkan{" "}
                    {kr(round(e.parts.trees))}
                  </small>
                )}
                <small>
                  {num(e.count)} sambærilegar sölur
                  {e.confidence &&
                    ` · áreiðanleiki ${e.confidence === "moderate" ? "í meðallagi" : "lítill"}`}
                  {e.stored
                    ? ` · reiknað daglega, óbreytt frá ${date(e.on)}`
                    : ` · reiknað ${date(e.on)}`}
                </small>
                <Link href={`/verdmat?property=${fastnum}`}>
                  Skoða verðmatið nánar →
                </Link>
              </dd>
            ) : (
              <dd>
                <strong>Ekkert mat</strong>
                <small>
                  {valuation?.reason ??
                    "Eignin fannst ekki í fasteignaskránni sem verðmatið notar."}
                </small>
              </dd>
            )}
          </div>
          {ad && (
            <div data-testid="overview-asking">
              <dt>{onMarket ? "Ásett verð" : "Síðasta auglýsing"}</dt>
              <dd>
                {onMarket ? (
                  <>
                    <strong>{kr(ad.price)}</strong>
                    {e && ad.price && (
                      <small>{askingGap(ad.price, e.central)}</small>
                    )}
                    <small>
                      {ad.daysKnown && ad.daysOnMarket !== null
                        ? `${num(ad.daysOnMarket)} dagar á sölu`
                        : `Fyrst séð ${date(ad.firstSeen)}`}
                      {ad.reductions > 0 &&
                        ` · lækkað ${ad.reductions === 1 ? "einu sinni" : `${ad.reductions} sinnum`}, samtals ${kr(ad.reducedBy)}`}
                    </small>
                  </>
                ) : (
                  <>
                    <strong>{AD_STATUS[ad.status] ?? ad.status}</strong>
                    <small>Síðast séð {date(ad.lastSeen)}</small>
                  </>
                )}
                <Link href={`/auglysingar/${ad.listingId}`}>
                  Skoða auglýsinguna →
                </Link>
              </dd>
            </div>
          )}
          <div data-testid="overview-last-sale">
            <dt>Síðasta skráða sala</dt>
            <dd>
              {latest ? (
                <>
                  <strong>{latest.price > 0 ? kr(latest.price) : "—"}</strong>
                  <small>
                    {date(latest.date)}
                    {lastStep?.ppm ? ` · ${num(lastStep.ppm)} kr./m²` : ""}
                    {latest.bundle > 0 && " · samningur um fleiri eignir"}
                  </small>
                </>
              ) : (
                <>
                  <strong>Engin</strong>
                  <small>Ekki seld frá 2006 (kaupskrá HMS)</small>
                </>
              )}
              {lastStep?.previous && (
                <small>
                  {percent(lastStep.previous.percent)} frá sölunni{" "}
                  {date(lastStep.previous.date)} (nafnverð)
                </small>
              )}
            </dd>
          </div>
          {indexChange && (
            <div data-testid="overview-index">
              <dt>Markaðurinn frá síðustu sölu</dt>
              <dd>
                <strong>{percent(indexChange.pct)}</strong>
                <small>
                  Vísitala íbúðaverðs á höfuðborgarsvæðinu (
                  {type === "house" ? "sérbýli" : "fjölbýli"}),{" "}
                  {month(indexChange.from)} – {month(indexChange.to)}. Á við
                  markaðinn, ekki þessa eign.
                </small>
              </dd>
            </div>
          )}
          <div>
            <dt>Fasteignamat</dt>
            <dd>
              {assessment !== null ? (
                <>
                  <strong>{kr(assessment)}</strong>
                  {planned !== null && planned !== assessment && (
                    <small>Fyrirhugað {kr(planned)}</small>
                  )}
                  {record?.assessmentSource === "register" &&
                    record.register?.assessmentYear && (
                      <small>
                        Fasteignamat {record.register.assessmentYear}, úr
                        fasteignaskrá Reykjavíkurborgar
                      </small>
                    )}
                </>
              ) : latest?.valuation ? (
                <>
                  <strong>{kr(latest.valuation)}</strong>
                  <small>við söluna {date(latest.date)}</small>
                </>
              ) : (
                <strong>—</strong>
              )}
              {fire !== null && <small>Brunabótamat {kr(fire)}</small>}
            </dd>
          </div>
          <div data-testid="overview-facts">
            <dt>Eignin</dt>
            <dd>
              <strong>
                {(type && TYPE[type]) ?? "Tegund óþekkt"} ·{" "}
                {sqm(unit?.area ?? null)}
              </strong>
              <small>
                {[
                  unit?.rooms ? `${num(unit.rooms)} herbergi` : null,
                  ad?.bedrooms ? `${num(ad.bedrooms)} svefnherbergi` : null,
                  ad?.bathrooms
                    ? `${numberIS(ad.bathrooms, 1)} baðherbergi`
                    : null,
                  `byggt ${year(unit?.built ?? data?.builtYear ?? null)}`,
                  data?.floorCode ? `hæðarnúmer ${data.floorCode}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
              {unit?.bundle && (
                <small>
                  Stærðin á við allan síðasta kaupsamning, ekki aðeins þessa
                  eign.
                </small>
              )}
              {ad && ad.features.length > 0 && (
                <ul className={s.chips} aria-label="Eiginleikar úr auglýsingu">
                  {ad.features.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              )}
            </dd>
          </div>
          {parts && level && (
            <div data-testid="overview-maintenance">
              <dt>Áætluð viðhaldsþörf</dt>
              <dd>
                <strong>{LEVEL[level]}</strong>
                <small>
                  {dueSummary(parts) ||
                    "Enginn helstu byggingarhluta nær venjulegum endingartíma næstu 10 ár."}
                </small>
                <a href="#vidhald">Nánar um viðhald →</a>
              </dd>
            </div>
          )}
          <div>
            <dt>Framkvæmdir</dt>
            <dd>
              {works.length ? (
                <ul className={s.works}>
                  {works.map((r) => (
                    <li key={r.id}>
                      {COMPONENT[r.component as keyof typeof COMPONENT] ??
                        r.component}
                      : {ACTION[r.action as keyof typeof ACTION] ?? r.action}{" "}
                      {r.yearTo ?? r.yearFrom}
                      {r.verification === "verified" ? "" : " (óstaðfest)"}
                    </li>
                  ))}
                </ul>
              ) : (
                <small>
                  {record
                    ? "Engar skráðar. Það þýðir ekki að ekkert hafi verið gert."
                    : "Framkvæmdasaga er aðeins til í gagnagrunninum."}
                </small>
              )}
              {record && <a href="#framkvaemdir">Framkvæmdasaga →</a>}
            </dd>
          </div>
        </dl>
      </div>
      {development && (
        <section className={s.development} aria-labelledby="verdthroun">
          <h3 id="verdthroun">
            Verðþróun{" "}
            <small>söluverð eignarinnar borið saman við markaðinn</small>
          </h3>
          <PriceDevelopmentChart
            development={development}
            estimate={
              e ? { central: e.central, low: e.low, high: e.high } : null
            }
            asOf={asOf}
          />
          <p className="micro">
            Línan sýnir hvert verðið frá sölunni {date(development.anchor.date)}{" "}
            hefði farið með vísitölu íbúðaverðs á höfuðborgarsvæðinu (
            {type === "house" ? "sérbýli" : "fjölbýli"}, Hagstofa Íslands) til{" "}
            {month(development.to)}. Vísitalan lýsir markaðnum, ekki þessari
            eign: endurbætur, ástand og kjör geta skýrt mun. Nafnverð, ekki
            leiðrétt fyrir verðbólgu. Aðeins samningar um þessa eign eina.
            {development.areaChanged &&
              " Skráð stærð eignarinnar er ekki sú sama í öllum samningunum, svo samanburðurinn er ótraustari."}
          </p>
        </section>
      )}
      <details className={s.sources} data-testid="overview-sources">
        <summary>
          Heimildir og áreiðanleiki: {HISTORY_STATUS[history.status]}
          {e?.confidence &&
            ` · verðmat ${e.confidence === "moderate" ? "í meðallagi áreiðanlegt" : "lítið áreiðanlegt"}`}
          {ad &&
            ` · auglýsing tengd ${ad.exact ? "með fastanúmeri" : "eftir heimilisfangi"}`}
        </summary>
        <ul>
          <li>
            {latest ? (
              <>
                Kaupsamningar, stærð, herbergi og byggingarár: kaupskrá HMS
                (nýjasti samningur um eignina {date(latest.date)}).
              </>
            ) : (
              <>
                Stærð, herbergi, byggingarár og fasteignamat: fasteignaskrá
                Reykjavíkurborgar (Landupplýsingakerfi Reykjavíkur
                {record?.register
                  ? `, sótt ${dateTime(record.register.loadedAt)}`
                  : ""}
                ); enginn kaupsamningur um eignina er í kaupskrá HMS (frá 2006).
              </>
            )}
            {report && (
              <>
                {" "}
                Gögn síðunnar uppfærð {dateTime(report.generatedAt)}; nýjasti
                samningur í þeim {date(report.latestSale)}.
              </>
            )}
            {data?.freshness.kaupskraChecked && (
              <>
                {" "}
                Gagnagrunnurinn athugaði kaupskrána síðast{" "}
                {dateTime(data.freshness.kaupskraChecked)}.
              </>
            )}
          </li>
          {record && (
            <li>
              {record.assessmentSource === "register"
                ? "Fasteignamat og brunabótamat: fasteignaskrá Reykjavíkurborgar, sótt um leið og stærðin."
                : "Fasteignamat og brunabótamat: HMS, eins og það var síðast sótt."}
            </li>
          )}
          {point && (
            <li>
              Staðsetning: Staðfangaskrá HMS
              {data?.freshness.stadfangChecked &&
                ` (athuguð ${dateTime(data.freshness.stadfangChecked)})`}
              .
            </li>
          )}
          <li>
            Áætlað markaðsverð: úr þinglýstum kaupsamningum sambærilegra eigna,
            sama aðferð og í Verðmati
            {e?.timeAdjusted
              ? ", verð færð til dagsins með vísitölu íbúðaverðs"
              : ""}
            {e?.blended
              ? ", að jöfnu við verðlíkan sem lært hefur af öllum sölum síðustu fimm ára á svæðinu"
              : ""}
            .{" "}
            {e?.stored
              ? "Matið er reiknað daglega úr gagnagrunninum (sjá Verðmatssögu); Verðmat reiknar það aftur úr nýjustu skrá síðunnar og getur vikið lítillega frá."
              : `Reiknað ${date(asOf)} úr nýjustu skrá síðunnar.`}{" "}
            Það er ekki löggilt verðmat.
          </li>
          {indexChange && (
            <li>Verðþróun: vísitala íbúðaverðs, Hagstofa Íslands.</li>
          )}
          {parts && (
            <li>
              Viðhaldsþörf: byggingarár og skráðar framkvæmdir borið saman við
              almennar forsendur um endingartíma; ekki kostnaður og ekki
              ástandsskoðun.
            </li>
          )}
          {viewer && data?.freshness.listingsSeen && (
            <li>
              Auglýsingar: fasteignir.visir.is, síðast sóttar{" "}
              {dateTime(data.freshness.listingsSeen)}.
              {ad &&
                (ad.exact
                  ? " Auglýsingin gefur upp fastanúmer eignarinnar."
                  : " Auglýsingin er tengd eigninni eftir heimilisfangi og merkingu íbúðar; tengingin getur verið röng.")}
            </li>
          )}
        </ul>
      </details>
    </section>
  );
}

function dueSummary(parts: PartOutlook[]) {
  const names = (st: PartOutlook["status"]) =>
    parts.filter((p) => p.status === st).map((p) => p.label);
  const due = names("due"),
    soon = names("soon");
  return [
    due.length ? `Komið á tíma: ${due.join(", ")}` : "",
    soon.length ? `innan 5 ára: ${soon.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function ComparablesSection({
  fastnum,
  valuation,
}: {
  fastnum: string;
  valuation: UnitEstimate | null;
}) {
  const e = valuation?.result ?? null;
  const rows = e ? topComparables(e) : [];
  return (
    <>
      <h2 className="history-heading" id="sambaerilegar">
        Sambærilegar eignir <small>sölurnar sem vega mest í matinu</small>
      </h2>
      {!e ? (
        <p className="micro">
          Engar sambærilegar sölur:{" "}
          {valuation?.reason ?? "verðmat ekki tiltækt."}
        </p>
      ) : (
        <>
          <div className="table-wrap">
            <table className="data-table" data-testid="comparables">
              <thead>
                <tr>
                  <th scope="col">Eign</th>
                  <th scope="col">Kaupsamningur</th>
                  <th scope="col" className="num">
                    Kaupverð
                  </th>
                  <th scope="col" className="num">
                    Stærð
                  </th>
                  <th scope="col" className="num">
                    Herb.
                  </th>
                  <th scope="col" className="num">
                    Byggt
                  </th>
                  <th scope="col" className="num">
                    Kr./m²{e.timeAdjusted ? " í dag" : ""}
                  </th>
                  <th scope="col" className="num">
                    Vægi
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td>
                      {c.propertyId ? (
                        <Link href={`/eign/${c.propertyId}`}>{c.address}</Link>
                      ) : (
                        c.address
                      )}
                    </td>
                    <td>{date(c.date)}</td>
                    <td className="num">{kr(c.price)}</td>
                    <td className="num">{sqm(c.area)}</td>
                    <td className="num">{num(c.rooms)}</td>
                    <td className="num">{year(c.built)}</td>
                    <td className="num">{num(c.ppm)}</td>
                    <td className="num">{numberIS(c.weight * 100, 1)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="micro">
            {num(rows.length)} af {num(e.count)} sölum í matinu, raðað eftir
            vægi (líkindi í stærð, herbergjafjölda, byggingarári og hversu nýleg
            salan er).{" "}
            <Link href={`/verdmat?property=${fastnum}`}>
              Allar sölurnar, kort og útilokun sölu í Verðmati →
            </Link>
          </p>
        </>
      )}
    </>
  );
}

export function MaintenanceSection({
  fastnum,
  parts,
  databaseAvailable,
}: {
  fastnum: string;
  parts: PartOutlook[] | null;
  databaseAvailable: boolean;
}) {
  const level = parts ? maintenanceLevel(parts) : null;
  return (
    <>
      <h2 className="history-heading" id="vidhald">
        Viðhaldsþörf <small>aldur helstu byggingarhluta, ekki kostnaður</small>
      </h2>
      {!parts || !level ? (
        <p className="micro">
          {databaseAvailable
            ? "Byggingarár eignarinnar er óþekkt, svo viðhaldsþörf er ekki áætluð."
            : "Viðhaldsþörf er áætluð úr gagnagrunninum, sem er ekki tengdur."}
        </p>
      ) : (
        <>
          <p className="micro">
            Áætluð viðhaldsþörf: <strong>{LEVEL[level]}</strong>.{" "}
            {level === "mikil"
              ? "Þrír eða fleiri helstu byggingarhlutar ná venjulegum endingartíma innan 5 ára."
              : level === "litil"
                ? "Enginn helstu byggingarhluta nær venjulegum endingartíma næstu 10 ár."
                : "Einhverjir byggingarhlutar ná venjulegum endingartíma næstu 10 ár."}
          </p>
          <div className="table-wrap">
            <table className="data-table" data-testid="maintenance-parts">
              <thead>
                <tr>
                  <th scope="col">Byggingarhluti</th>
                  <th scope="col">Talið frá</th>
                  <th scope="col" className="num">
                    Venjulegur endingartími
                  </th>
                  <th scope="col" className="num">
                    Nær endingartíma
                  </th>
                  <th scope="col">Staða</th>
                </tr>
              </thead>
              <tbody>
                {parts.map((p) => (
                  <tr key={p.group} className={s[p.status]}>
                    <td>
                      {p.label[0].toLocaleUpperCase("is") + p.label.slice(1)}
                    </td>
                    <td>
                      {year(p.since)}{" "}
                      <small>
                        {p.renewed ? "(skráð endurnýjun)" : "(byggingarár)"}
                      </small>
                    </td>
                    <td className="num">{num(p.life)} ár</td>
                    <td className="num">{year(p.due)}</td>
                    <td>{PART_STATUS[p.status]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="micro">
            Aldur er talinn frá byggingarári eða síðustu skráðu endurnýjun (ekki
            að hluta, ekki málun). Framkvæmdir sem enginn hefur skráð gera
            áætlunina of háa, aldrei of lága. Endingartími er almenn forsenda,
            ekki mat á ástandi þessa húss.{" "}
            <Link href={`/vidhald?fastnum=${fastnum}`}>
              Gera viðhaldsáætlun með kostnaði →
            </Link>
          </p>
        </>
      )}
    </>
  );
}

export function NearbySection({
  nearby,
  viewer,
  databaseAvailable,
}: {
  nearby: Nearby | null;
  viewer: Viewer;
  databaseAvailable: boolean;
}) {
  return (
    <>
      <h2 className="history-heading" id="nagrenni">
        Nágrenni{" "}
        <small>innan {num(NEARBY_RADIUS_M)} m frá staðfangi eignarinnar</small>
      </h2>
      {!nearby ? (
        <p className="micro">
          {databaseAvailable
            ? "Nágrenni er ekki tiltækt fyrir þessa eign."
            : "Nágrenni er reiknað úr gagnagrunninum, sem er ekki tengdur."}
        </p>
      ) : !nearby.located ? (
        <p className="micro">
          Staðfang eignarinnar hefur ekki einn viðurkenndan hnitpunkt, svo
          nágrenni er ekki reiknað.
        </p>
      ) : (
        <>
          <h3 className={s.subheading}>
            Nýlegar sölur{" "}
            <small>síðustu {NEARBY_MONTHS} mánuði, þinglýst kaupverð</small>
          </h3>
          {nearby.sales.length === 0 ? (
            <p className="micro">Engar nothæfar sölur fundust.</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table" data-testid="nearby-sales">
                <thead>
                  <tr>
                    <th scope="col">Eign</th>
                    <th scope="col">Kaupsamningur</th>
                    <th scope="col" className="num">
                      Kaupverð
                    </th>
                    <th scope="col" className="num">
                      Stærð
                    </th>
                    <th scope="col" className="num">
                      Kr./m²
                    </th>
                    <th scope="col" className="num">
                      Fjarlægð
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {nearby.sales.map((x) => (
                    <tr key={`${x.faerslunumer}-${x.fastnum}`}>
                      <td>
                        <Link href={`/eign/${x.fastnum}`}>{x.address}</Link>
                      </td>
                      <td>{date(x.contract_date)}</td>
                      <td className="num">{kr(x.price_isk)}</td>
                      <td className="num">{sqm(x.area_m2)}</td>
                      <td className="num">
                        {x.area_m2 ? num(x.price_isk / x.area_m2) : "—"}
                      </td>
                      <td className="num">{num(x.distance_m)} m</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <h3 className={s.subheading}>
            Í auglýsingu <small>ásett verð, ekki kaupverð</small>
          </h3>
          {!viewer ? (
            <p className="micro">
              Skráðu þig inn til að sjá eignir á sölu í nágrenninu.
            </p>
          ) : nearby.listings.length === 0 ? (
            <p className="micro">Engar virkar auglýsingar í nágrenninu.</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table" data-testid="nearby-listings">
                <thead>
                  <tr>
                    <th scope="col">Eign</th>
                    <th scope="col" className="num">
                      Ásett verð
                    </th>
                    <th scope="col" className="num">
                      Stærð
                    </th>
                    <th scope="col">Fyrst séð</th>
                    <th scope="col" className="num">
                      Fjarlægð
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {nearby.listings.map((x) => (
                    <tr key={x.listing_id}>
                      <td>
                        <Link href={`/auglysingar/${x.listing_id}`}>
                          {x.address}
                        </Link>
                      </td>
                      <td className="num">{kr(x.current_price)}</td>
                      <td className="num">{sqm(x.area_m2)}</td>
                      <td>{date(x.first_seen_at)}</td>
                      <td className="num">{num(x.distance_m)} m</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="micro">
            <a href="#yfirlit">Sölurnar eru líka á kortinu í yfirlitinu ↑</a>
          </p>
        </>
      )}
    </>
  );
}
