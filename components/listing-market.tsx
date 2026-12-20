// "Auglýsingamarkaðurinn" on /markadur: statistics of collected
// advertisements from the database (lib/listing-analytics.ts). Server
// component; renders nothing without a database or before any collection.
import Link from "next/link";
import { connection } from "next/server";
import { databaseConfigured, getPool } from "@/lib/db/pool";
import { date, num, numberIS, percent } from "@/lib/format";
import {
  cachedListingMarket,
  DIMENSIONS,
  parseMarketParams,
  PERIODS,
  type Dimension,
  type MarketRow,
  type Period,
  type Stat,
} from "@/lib/listing-analytics";
import { SAMPLE } from "@/lib/sample";
import styles from "./listing-market.module.css";

const MONTHS = [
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
const BY: Record<Dimension, string> = {
  all: "Allt svæðið",
  municipality: "Eftir sveitarfélögum",
  postcode: "Eftir póstnúmerum",
  type: "Eftir tegund eignar",
};

export const monthLabel = (ym: string) =>
  `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

function StatCell({ s, format }: { s: Stat; format: (v: number) => string }) {
  if (s.flag === "suppressed")
    return (
      <td>
        <span
          className={styles.suppressed}
          title={`Ekki birt: færri en ${SAMPLE.median} athuganir`}
        >
          —
        </span>
        <small>n = {num(s.n)}</small>
      </td>
    );
  return (
    <td>
      <span
        className={s.flag === "low" ? styles.flagged : undefined}
        title={
          s.flag === "low"
            ? `Fáar athuganir (færri en ${SAMPLE.warn}); túlkaðu varlega`
            : undefined
        }
      >
        {format(s.value!)}
      </span>
      <small>n = {num(s.n)}</small>
    </td>
  );
}

const days = (v: number) => `${numberIS(v, 0)} d.`;
const pct = (v: number) => percent(v);
const kr = (v: number) => `${num(Math.round(v))} kr.`;

function Rows({
  rows,
  first,
}: {
  rows: MarketRow[];
  first: "month" | "group";
}) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col">{first === "month" ? "Mánuður" : "Hópur"}</th>
            <th scope="col">
              {first === "month"
                ? "Í auglýsingu í lok mánaðar"
                : "Í auglýsingu nú"}
            </th>
            <th scope="col">Nýjar</th>
            <th scope="col">Hættar í auglýsingu</th>
            <th scope="col">Staðfestar sölur</th>
            <th scope="col">Eignir lækkaðar</th>
            <th scope="col">Lækkun, miðgildi</th>
            <th scope="col">Dagar á markaði, miðgildi</th>
            <th scope="col">Söluverð m.v. síðasta ásetta verð</th>
            <th scope="col">Söluverð m.v. upphaflegt ásett verð</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.month}|${r.group}`}>
              <th scope="row">
                {first === "month" ? monthLabel(r.month!) : r.label}
              </th>
              <td>
                {r.inventory === null ? (
                  <span
                    className={styles.suppressed}
                    title="Söfnun var ekki hafin"
                  >
                    —
                  </span>
                ) : (
                  num(r.inventory)
                )}
              </td>
              <td>{r.observed ? num(r.newListings) : "—"}</td>
              <td>{r.observed ? num(r.removed) : "—"}</td>
              <td>
                {num(r.sold)}
                {r.soldBeforeSeen > 0 && (
                  <small>
                    {num(r.soldBeforeSeen)} fyrir fyrstu skráningu okkar
                  </small>
                )}
              </td>
              <td>{r.observed ? num(r.reductions.properties) : "—"}</td>
              <StatCell
                s={r.reductions.medianPct}
                format={(v) => percent(-v)}
              />
              <StatCell s={r.daysOnMarket.median} format={days} />
              <StatCell s={r.saleVsLast} format={pct} />
              <StatCell s={r.saleVsOriginal} format={pct} />
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function href(
  params: Record<string, string | string[] | undefined>,
  change: { ag?: Dimension; at?: Period },
) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params))
    if (typeof v === "string" && k !== "ag" && k !== "at") q.set(k, v);
  const ag = change.ag ?? (params.ag as string | undefined);
  const at = change.at ?? (params.at as string | undefined);
  if (ag && ag !== "all") q.set("ag", ag);
  if (at && at !== "12") q.set("at", at);
  const s = q.toString();
  return `/markadur${s ? `?${s}` : ""}#auglysingamarkadur`;
}

export async function ListingMarketSection({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  await connection(); // per request, also in a build without DATABASE_URL
  if (!databaseConfigured()) return null;
  const params = parseMarketParams(searchParams);
  let data;
  try {
    data = await cachedListingMarket(getPool(), params);
  } catch (e) {
    console.error(
      JSON.stringify({
        level: "error",
        msg: "listing market failed",
        error: (e as Error).message,
      }),
    );
    return (
      <section className={styles.section} id="auglysingamarkadur">
        <h2>Auglýsingamarkaðurinn</h2>
        <p className="notice">
          Ekki tókst að sækja tölur um auglýsingar úr gagnagrunninum.
        </p>
      </section>
    );
  }
  if (!data) return null;
  const { window: w, current: c } = data;
  const groupRows = data.groups;
  return (
    <section
      className={styles.section}
      id="auglysingamarkadur"
      aria-labelledby="auglysingamarkadur-titill"
    >
      <span className="eyebrow">ÁSETT VERÐ · SÖLUAUGLÝSINGAR</span>
      <h2 id="auglysingamarkadur-titill">Auglýsingamarkaðurinn</h2>
      <p className={styles.lead}>
        Eignir í söluauglýsingum
        {data.scope === "all"
          ? ""
          : ` á póstnúmerum ${data.scope.replaceAll("-", "–").replaceAll(",", ", ")}`}
        . Sama eign sem fleiri en ein fasteignasala auglýsir er talin einu
        sinni. Ásett verð er ekki kaupverð; söluverð kemur aðeins úr kaupskrá og
        er borið saman við ásett verð sem hlutfall.
      </p>
      <p className="notice" data-testid="observation-window">
        Við fórum fyrst að safna auglýsingum{" "}
        <strong>{date(w.startedAt)}</strong> og höfum fylgst með markaðnum í{" "}
        <strong>{w.span.text}</strong> ({num(w.syncs)}{" "}
        {w.syncs === 1 ? "sókn" : "sóknir"}, síðast {date(w.lastSeenAt)}).
        Dagsetningar miðast við hvenær við sáum auglýsingu fyrst, ekki hvenær
        hún var birt
        {w.publishedKnown === 0
          ? " (heimildin gefur ekki upp birtingardag)"
          : ""}
        .
        {w.span.short && (
          <>
            {" "}
            Tímabilið er enn of stutt til að segja til um daga á markaði,
            verðlækkanir eða hve margar eignir hætta í auglýsingu; þær tölur
            verða marktækar eftir nokkrar vikur.
          </>
        )}
      </p>

      <div className={`panel ${styles.figures}`}>
        <div className={styles.figure}>
          <strong>{num(c.properties)}</strong>
          <span>eignir í auglýsingu nú ({num(c.ads)} auglýsingar)</span>
        </div>
        <div className={styles.figure}>
          <strong>{num(c.newSinceStart)}</strong>
          <span>nýjar eignir síðan söfnun hófst</span>
        </div>
        <div className={styles.figure}>
          <strong>{num(c.unavailable)}</strong>
          <span>sáust ekki í síðustu sókn (ekki enn taldar hættar)</span>
        </div>
        <div className={styles.figure}>
          <strong>{num(c.reducedProperties)}</strong>
          <span>eignir hafa lækkað í verði meðan við fylgdumst með</span>
        </div>
        <div className={styles.figure}>
          <strong>{num(c.sold)}</strong>
          <span>auglýstar eignir með staðfesta sölu í kaupskrá</span>
        </div>
        <div className={styles.figure}>
          <strong>
            {c.age.median.value === null ? "—" : days(c.age.median.value)}
          </strong>
          <span>
            miðgildi daga í auglýsingu (n = {num(c.age.median.n)});{" "}
            {num(c.age.censored)} voru þegar auglýstar þegar söfnun hófst
          </span>
        </div>
      </div>

      <nav className={styles.selectors} aria-label="Skipting og tímabil">
        <div>
          <span>Skipting:</span>
          {(Object.keys(DIMENSIONS) as Dimension[]).map((d) => (
            <Link
              key={d}
              className={styles.choice}
              aria-current={d === data.params.dimension ? "true" : undefined}
              href={href(searchParams, { ag: d })}
              scroll={false}
            >
              {DIMENSIONS[d]}
            </Link>
          ))}
        </div>
        <div>
          <span>Tímabil:</span>
          {(Object.keys(PERIODS) as Period[]).map((p) => (
            <Link
              key={p}
              className={styles.choice}
              aria-current={p === data.params.period ? "true" : undefined}
              href={href(searchParams, { at: p })}
              scroll={false}
            >
              {PERIODS[p].label}
            </Link>
          ))}
        </div>
      </nav>

      {data.params.dimension !== "all" && (
        <>
          <h3>
            {BY[data.params.dimension]} —{" "}
            {PERIODS[data.params.period].label.toLowerCase()}
          </h3>
          <div className={`panel ${styles.tablePanel}`}>
            <Rows rows={groupRows} first="group" />
          </div>
        </>
      )}
      <h3>Eftir mánuðum — allt svæðið</h3>
      <div className={`panel ${styles.tablePanel}`}>
        <Rows rows={data.months} first="month" />
      </div>

      <dl className={styles.notes}>
        <dt>Talning</dt>
        <dd>
          Hver eign er talin einu sinni þótt hún sé auglýst oftar. Eignir utan
          póstnúmera sem fylgst er með eru ekki taldar.
        </dd>
        <dt>Nýjar og hættar</dt>
        <dd>
          Ný eign sást fyrst eftir að söfnun hófst. Eign telst hætt í auglýsingu
          þegar hún hefur vantað í minnst þrjár sóknir í 48 klukkustundir; það
          þýðir ekki að hún hafi selst.
        </dd>
        <dt>Dagar á markaði</dt>
        <dd>
          Aðeins eignir sem við sáum frá fyrsta degi. Eignir sem voru þegar
          auglýstar þegar söfnun hófst eru ekki með, því upphaf þeirra er
          óþekkt.
        </dd>
        <dt>Staðfestar sölur</dt>
        <dd>
          Þinglýstur kaupsamningur í kaupskrá HMS um tengda íbúð, eftir
          dagsetningu samnings. Söluverð er borið saman við ásett verð sem
          hlutfallslegur munur, aldrei lagt saman við það.
        </dd>
        <dt>Fá gögn</dt>
        <dd>
          Miðgildi byggð á færri en {SAMPLE.median} athugunum eru ekki birt (—);
          færri en {SAMPLE.warn} eru merkt með *.
        </dd>
      </dl>
      <p className="micro">
        <Link href="/auglysingar">Leita í öllum auglýsingum →</Link>
      </p>
    </section>
  );
}
