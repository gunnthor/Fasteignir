// Database sections of the property page: advertisement history (asking
// prices, never mixed with registered sale prices; signed-in only), renovation
// evidence, valuation history, assessment history and following. Server
// components; app/eign/[fastnum]/page.tsx puts them in order (§19).
import Link from "next/link";
import { followProperty } from "@/app/minar-eignir/actions";
import { isFollowing } from "@/lib/app/user-data";
import { getPool } from "@/lib/db/pool";
import { date, num, numberIS } from "@/lib/format";
import { ACTION, COMPONENT, SCOPE, STAGE } from "@/lib/listing-renovations";
import { USER_SOURCES } from "@/lib/app/renovations";
import { withdrawRenovationAction } from "@/app/eign/actions";
import { RenovationEntry } from "./renovation-entry";
import type { PropertyRecord } from "@/lib/property-db";
import { ValuationChart } from "./valuation-chart";

const kr = (n: number | null) =>
  n == null ? "verð ekki gefið" : `${num(n)} kr.`;
const STATUS: Record<string, string> = {
  active: "Í auglýsingu",
  reserved: "Frátekin",
  unavailable: "Sást ekki í síðustu sókn",
  removed: "Ekki lengur auglýst",
  sold_reported: "Seld skv. auglýsanda",
  sold_confirmed: "Sala staðfest í kaupskrá",
  out_of_scope: "Utan vaktaðra póstnúmera",
};
const EVENT: Record<string, string> = {
  listed: "Auglýst",
  price_reduced: "Verð lækkað",
  price_increased: "Verð hækkað",
  price_hidden: "Verð falið",
  price_shown: "Verð birt",
  removed: "Ekki lengur auglýst",
  relisted: "Auglýst aftur",
  reserved: "Frátekin",
  sold_reported: "Seld skv. auglýsanda",
  sold_confirmed: "Sala staðfest",
  out_of_scope: "Ekki lengur fylgst með (utan vaktaðra póstnúmera)",
};
const ASSESSMENT: Record<string, string> = {
  fasteignamat: "Fasteignamat",
  fasteignamat_fyrirhugad: "Fyrirhugað fasteignamat",
  brunabotamat: "Brunabótamat",
};
const SOURCE_KIND: Record<string, string> = {
  listing: "auglýsing",
  manual: "handskráð",
  permit: "byggingarleyfi",
  inspection: "ástandsskýrsla",
  user: "notandi",
  historical: "heimild",
};
// Stages a person can enter by hand (lib/app/renovations.ts parseManualClaim).
const ENTRY_STAGES = {
  completed: "Lokið",
  underway: "Í vinnslu",
  planned: "Fyrirhugað",
  required: "Nauðsynlegt",
  recommended: "Mælt með",
  negated: "Aldrei gert (upprunalegt)",
};
// Valuation methods of analytics.property_valuations.model (D9, D36, D37,
// D42).
const METHOD: Record<string, string> = {
  "ensemble-v3": "Samsett, með fasteignamati",
  "ensemble-v2": "Samsett (jafnt vægi, til D42)",
  "ensemble-v1": "Samsett (eldra líkan)",
  "comparables-v1-index": "Sambærilegar sölur",
  "comparables-v1": "Sambærilegar sölur án vísitölu",
};
const days = (a: string, b: string) =>
  Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000));
const label = <T extends Record<string, string>>(m: T, k: string) =>
  (m as Record<string, string>)[k] ?? k;

// Who may see unverified website entries and advertisement-derived facts.
export type Viewer = { userId: number } | null;

// Asking-price history of the advertisements matched to the property ("Verðsaga").
// Advertisement data needs sign-in (D18, D28, D33).
export function AdHistorySection({
  fastnum,
  record,
  viewer,
}: {
  fastnum: string;
  record: PropertyRecord;
  viewer: Viewer;
}) {
  return (
    <>
      <h2 className="history-heading" id="auglysingar">
        Auglýsingasaga <small>ásett verð, ekki kaupverð</small>
      </h2>
      {!viewer ? (
        <p className="micro">
          <Link href={`/innskraning?next=/eign/${fastnum}`}>
            Skráðu þig inn
          </Link>{" "}
          til að sjá söluauglýsingar eignarinnar, ásett verð og verðbreytingar.
        </p>
      ) : !record.listingsCollected ? (
        <p className="micro">
          Söluauglýsingum er ekki safnað enn, svo hér er engin auglýsingasaga.
        </p>
      ) : record.listings.length === 0 ? (
        <p className="micro">
          Engin auglýsing hefur verið tengd þessari eign síðan söfnun hófst
          (desember 2026). Auglýsingar án merkingar íbúðar tengjast aðeins
          húsinu, ekki einstakri íbúð.
        </p>
      ) : (
        <ol className="history-list" data-testid="ad-history">
          {record.listings.map((l) => (
            <li
              key={l.listingId}
              className="panel"
              style={{ padding: 16, marginBottom: 12 }}
            >
              <strong>{label(STATUS, l.status)}</strong> · {l.source}
              {l.agency ? ` · ${l.agency}` : ""} ·{" "}
              <Link href={`/auglysingar/${l.listingId}`}>myndir og lýsing</Link>
              {l.url && (
                <>
                  {" "}
                  ·{" "}
                  <a href={l.url} rel="noreferrer nofollow" target="_blank">
                    fasteignir.is
                  </a>
                </>
              )}
              <p className="micro">
                Fyrst séð {date(l.firstSeen)}, síðast {date(l.lastSeen)} (
                {days(l.firstSeen, l.removedAt ?? l.lastSeen)} dagar).
                {l.summary.original !== null && (
                  <>
                    {" "}
                    Upphaflegt verð {kr(l.summary.original)}, núverandi{" "}
                    {kr(l.summary.current)}.
                  </>
                )}
                {l.summary.reductions > 0 && (
                  <>
                    {" "}
                    Lækkað{" "}
                    {l.summary.reductions === 1
                      ? "einu sinni"
                      : `${l.summary.reductions} sinnum`}
                    , samtals {kr(l.summary.reducedBy)}
                    {l.summary.totalChangePct !== null
                      ? ` (${numberIS(l.summary.totalChangePct, 1)}%)`
                      : ""}
                    .
                  </>
                )}
                {l.soldPrice !== null && l.soldDate && (
                  <>
                    {" "}
                    Þinglýst kaupverð {kr(l.soldPrice)} ({date(l.soldDate)}).
                  </>
                )}
              </p>
              <ul className="micro">
                {l.events.map((e, i) => (
                  <li key={i}>
                    {date(e.at)}: {label(EVENT, e.event)}
                    {e.detail && "from" in e.detail && "to" in e.detail
                      ? ` úr ${kr(e.detail.from as number | null)} í ${kr(e.detail.to as number | null)}`
                      : ""}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

// Renovation claims that may be shown: unverified website entries only to
// signed-in users (D29).
export function visibleRenovations(record: PropertyRecord, viewer: Viewer) {
  return record.renovations.filter(
    (r) => viewer || r.sourceKind !== "user" || r.verification === "verified",
  );
}

export function RenovationSection({
  fastnum,
  record,
  viewer,
}: {
  fastnum: string;
  record: PropertyRecord;
  viewer: Viewer;
}) {
  const renovations = visibleRenovations(record, viewer);
  return (
    <>
      <h2 className="history-heading" id="framkvaemdir">
        Framkvæmdasaga <small>úr auglýsingum og öðrum heimildum</small>
      </h2>
      {renovations.length === 0 ? (
        <p className="micro">
          Engar upplýsingar um framkvæmdir hafa fundist. Það þýðir ekki að
          ekkert hafi verið gert.
        </p>
      ) : (
        <ul className="micro renovation-list" data-testid="renovations">
          {renovations.map((r) => (
            <li
              key={r.id}
              className={
                r.verification === "verified" || r.sourceKind !== "user"
                  ? undefined
                  : "renovation-pending"
              }
            >
              <span>
                <strong>{label(COMPONENT, r.component)}</strong>:{" "}
                {label(ACTION, r.action)}
                {r.extent === "partial" ? " að hluta" : ""} (
                {label(SCOPE, r.scope)}) · {label(STAGE, r.stage)}
                {r.yearFrom
                  ? ` · ${r.yearTo && r.yearTo !== r.yearFrom ? `${r.yearFrom}–${r.yearTo}` : r.yearFrom}${r.estimated ? " (áætlað)" : ""}`
                  : ""}
                {" · "}heimild:{" "}
                {r.sourceLabel ?? label(SOURCE_KIND, r.sourceKind)}
                {r.verification === "verified"
                  ? ", staðfest"
                  : r.verification === "conflicting"
                    ? ", stangast á við aðrar upplýsingar"
                    : r.sourceKind === "user"
                      ? ", bíður staðfestingar"
                      : ", óstaðfest"}
              </span>
              {viewer &&
                r.submittedBy === viewer.userId &&
                r.sourceKind === "user" &&
                r.verification === "unverified" && (
                  <form action={withdrawRenovationAction}>
                    <input type="hidden" name="fastnum" value={fastnum} />
                    <input type="hidden" name="id" value={r.id} />
                    <button className="text-button">Draga til baka</button>
                  </form>
                )}
            </li>
          ))}
        </ul>
      )}
      {viewer ? (
        <RenovationEntry
          fastnum={fastnum}
          sources={USER_SOURCES}
          components={COMPONENT}
          actions={ACTION}
          stages={ENTRY_STAGES}
          scopes={SCOPE}
        />
      ) : (
        <p className="micro">
          <Link href={`/innskraning?next=/eign/${fastnum}`}>
            Skráðu þig inn
          </Link>{" "}
          til að skrá framkvæmdir sem þú veist um.
        </p>
      )}
    </>
  );
}

export function AssessmentSection({ record }: { record: PropertyRecord }) {
  if (!record.assessments.length) return null;
  return (
    <>
      <h2 className="history-heading" id="fasteignamat">
        Fasteignamat og brunabótamat{" "}
        <small>
          {record.assessmentSource === "register"
            ? `frá HMS, eins og fasteignaskrá Reykjavíkurborgar birtir það${record.register?.assessmentYear ? ` (fasteignamat ${record.register.assessmentYear})` : ""}`
            : "frá HMS"}
        </small>
      </h2>
      <ul className="micro">
        {Object.keys(ASSESSMENT).map((kind) => {
          const rows = record.assessments.filter((a) => a.kind === kind);
          const current = rows.find((a) => a.to === null);
          const previous = rows.filter((a) => a.to !== null).at(-1);
          if (!current) return null;
          // Load dates are ours, not HMS's, so only values are shown.
          return (
            <li key={kind}>
              {ASSESSMENT[kind]}: {kr(current.value)}
              {previous ? ` (áður ${kr(previous.value)})` : ""}
            </li>
          );
        })}
      </ul>
    </>
  );
}

// The current value of one kind of assessment, or null.
export function currentAssessment(record: PropertyRecord | null, kind: string) {
  return (
    record?.assessments.find((a) => a.kind === kind && a.to === null)?.value ??
    null
  );
}

// "Vöktun" (§9, §19): follow the property from its page.
export async function WatchSection({
  fastnum,
  viewer,
}: {
  fastnum: string;
  viewer: Viewer;
}) {
  const following = viewer
    ? await isFollowing(getPool(), viewer.userId, fastnum)
    : false;
  return (
    <>
      <h2 className="history-heading" id="voktun">
        Vöktun <small>tilkynningar um eignina</small>
      </h2>
      {!viewer ? (
        <p className="micro">
          <Link href={`/innskraning?next=/eign/${fastnum}`}>
            Skráðu þig inn til að fylgjast með
          </Link>{" "}
          eigninni og fá tilkynningu þegar hún er auglýst, verð breytist, hún
          selst eða verðmatið breytist.
        </p>
      ) : (
        <>
          <div className="history-actions">
            {following ? (
              <Link className="text-button" href="/minar-eignir">
                Þú fylgist með þessari eign
              </Link>
            ) : (
              <form action={followProperty}>
                <input type="hidden" name="fastnum" value={fastnum} />
                <button className="text-button">Fylgjast með eigninni</button>
              </form>
            )}
            <Link
              className="text-button"
              href={`/samanburdur/eignir?f=${fastnum}`}
            >
              Bera saman við aðrar eignir
            </Link>
          </div>
          <p className="micro">
            {following
              ? "Tilkynningar berast um nýjar auglýsingar, verðbreytingar, sölu, skráða kaupsamninga, verulegar breytingar á verðmati og nýjar upplýsingar um framkvæmdir. Tíðni og tegundum breytirðu í Mínum eignum."
              : "Þegar þú fylgist með eigninni færðu tilkynningu um nýjar auglýsingar, verðbreytingar, sölu, skráða kaupsamninga, verulegar breytingar á verðmati og nýjar upplýsingar um framkvæmdir."}
          </p>
        </>
      )}
    </>
  );
}

// The current asking price of an advertisement still on the market.
export function askingPrice(record: PropertyRecord) {
  const l = record.listings.find(
    (x) => x.status === "active" || x.status === "reserved",
  );
  return l?.summary.current ?? null;
}

// "Frávik frá ásettu verði" (§8.4): how far the asking price lies from the
// estimate, as a share of the estimate.
export function askingGap(asking: number, estimate: number) {
  const pct = ((asking - estimate) / estimate) * 100;
  return Math.abs(pct) < 0.05
    ? "jafnt áætluðu markaðsverði"
    : `${numberIS(Math.abs(pct), 1)}% ${pct > 0 ? "yfir" : "undir"} áætluðu markaðsverði`;
}

// Verðmatssaga: the stored comparable-sales estimates (changes only), newest
// first. Asking prices are never part of them.
export function ValuationHistory({
  valuations,
  fastnum,
  asking,
}: {
  valuations: PropertyRecord["valuations"];
  fastnum: string;
  asking: number | null;
}) {
  if (!valuations.length) return null;
  const rows = [...valuations].reverse();
  const latest = rows[0];
  const first = valuations.find((v) => v.available);
  // One model per chart: the latest row's (D9 index vs plain).
  const points = valuations
    .filter((v) => v.available && v.model === latest.model)
    .map((v) => ({
      on: v.on,
      central: v.central!,
      low: v.low!,
      high: v.high!,
    }));
  return (
    <>
      <h2 className="history-heading" id="verdmatssaga">
        Verðmatssaga <small>mat úr þinglýstum sölum</small>
      </h2>
      <p className="micro">
        {latest.available && latest.central !== null ? (
          <>
            Nýjasta mat ({date(latest.on)}):{" "}
            <strong>{kr(latest.central)}</strong> (bil {kr(latest.low)}–
            {kr(latest.high)}, {num(latest.comparables)} sambærilegar sölur).
            {first && first !== latest && first.central !== null && (
              <>
                {" "}
                Breyting frá fyrsta mati ({date(first.on)}):{" "}
                {numberIS(
                  ((latest.central - first.central) / first.central) * 100,
                  1,
                )}
                %.
              </>
            )}
          </>
        ) : (
          <>
            Ekkert mat nýlega: {latest.reason ?? "of fáar sambærilegar sölur"}.
          </>
        )}{" "}
        <Link href={`/verdmat?property=${fastnum}`}>
          Skoða verðmatið nánar →
        </Link>
      </p>
      {asking !== null && latest.available && latest.central !== null && (
        <p className="micro" data-testid="asking-gap">
          Ásett verð í auglýsingu: <strong>{kr(asking)}</strong>,{" "}
          {askingGap(asking, latest.central)}. Ásett verð er ekki notað í
          matinu.
        </p>
      )}
      {points.length > 0 && <ValuationChart points={points} asking={asking} />}
      {points.length > 0 &&
        valuations.some((v) => v.available && v.model !== latest.model) && (
          <p className="micro">
            Grafið sýnir mat með núverandi aðferð (
            {METHOD[latest.model] ?? latest.model}
            ); eldri línur töflunnar með annarri aðferð eru ekki á því.
          </p>
        )}
      {rows.length > 1 && (
        <div className="table-wrap">
          <table className="data-table" data-testid="valuation-history">
            <thead>
              <tr>
                <th scope="col">Dagsetning</th>
                <th scope="col">Mat</th>
                <th scope="col">Bil</th>
                <th scope="col">Sölur</th>
                <th scope="col">Úr sölum</th>
                <th scope="col">Úr verðlíkani</th>
                <th scope="col">Aðferð</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 24).map((v) => (
                <tr key={`${v.on}${v.model}`}>
                  <td>{date(v.on)}</td>
                  <td>{v.available ? kr(v.central) : "Ekkert mat"}</td>
                  <td>
                    {v.available
                      ? `${kr(v.low)}–${kr(v.high)}`
                      : (v.reason ?? "—")}
                  </td>
                  <td>{num(v.comparables)}</td>
                  <td>{v.parts ? kr(v.parts.comparables) : "—"}</td>
                  <td>{v.parts ? kr(v.parts.trees) : "—"}</td>
                  <td>{METHOD[v.model] ?? v.model}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="micro">
        Ný lína er skráð þegar matið breytist um 0,5% eða meira, eða á fjögurra
        vikna fresti. Matið er ekki löggilt verðmat.
      </p>
    </>
  );
}
