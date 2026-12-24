// Auglýsingasafn: advanced search over every collected advertisement
// (database only; MASTER_PROMPT §15). A plain GET form, validated on the
// server (lib/listing-search.ts), so every search is a shareable URL.
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { ListingSearchMap } from "@/components/listing-search-map";
import { SaveSearch } from "@/components/save-search";
import styles from "@/components/listing-market.module.css";
import adStyles from "@/components/listing-ad.module.css";
import type { ListingPoint } from "@/components/listings-map";
import { requireUser } from "@/lib/auth/session";
import { databaseConfigured, getPool } from "@/lib/db/pool";
import { date, num, percent, year } from "@/lib/format";
import { observationSpan, readOnly, TYPE_LABEL } from "@/lib/listing-analytics";
import { areaParam } from "@/lib/search-area";
import { COMPONENT } from "@/lib/listing-renovations";
import {
  MAINTENANCE_LEVELS,
  MAINTENANCE_PARTS,
} from "@/lib/maintenance-filters";
import {
  MAJOR_WORKS_YEARS,
  RENOVATION_GROUPS,
  RENOVATION_YEARS,
  type RenovationGroup,
} from "@/lib/renovation-filters";
import {
  activeFilterCount,
  describeSearch,
  PLACE_RADII,
  resolvePlace,
  LARGE_CUT_PCT,
  LONG_LISTED_DAYS,
  MAP_LIMIT,
  PAGE_SIZE,
  parseSearch,
  PROPERTY_TYPES,
  RECENT_DAYS,
  searchListings,
  listingWindow,
  savedSearchKey,
  searchOptions,
  searchQuery,
  SORTS,
  STATUSES,
  AREA_MISMATCH_PCT,
  DUE_SOON_YEARS,
  ESTIMATE_GAP_PCT,
  FEATURES,
  type FeatureKey,
  investigationReasons,
  NEARBY_SALE_DAYS,
  type DuePart,
  type SearchFilters,
  type SearchRow,
} from "@/lib/listing-search";

export const metadata: Metadata = {
  title: "Auglýsingasafn — ítarleg leit",
  description:
    "Leitaðu í öllum söluauglýsingum sem Fasteign hefur safnað, með verðsögu, dögum á markaði og byggingarári úr fasteignaskrá.",
  robots: { index: false },
};

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const STATUS_LABEL: Record<string, string> = {
  active: "Í auglýsingu",
  reserved: "Frátekin",
  unavailable: "Sást ekki í síðustu sókn",
  removed: "Ekki lengur auglýst",
  sold_reported: "Seld skv. auglýsanda",
  sold_confirmed: "Sala staðfest",
  out_of_scope: "Utan vaktaðra póstnúmera",
};

// Form values in the form's units, with a decimal comma.
const shown = (n: number | null, scale = 1) =>
  n === null ? "" : String(n / scale).replace(".", ",");

function Range({
  label,
  from,
  to,
  names,
  scale = 1,
  hint,
}: {
  label: string;
  from: number | null;
  to: number | null;
  names: [string, string];
  scale?: number;
  hint?: string;
}) {
  return (
    <fieldset>
      <legend>{label}</legend>
      <div className={styles.pair}>
        <input
          name={names[0]}
          inputMode="decimal"
          defaultValue={shown(from, scale)}
          placeholder={hint ? `frá (${hint})` : "frá"}
          aria-label={`${label} frá`}
        />
        <input
          name={names[1]}
          inputMode="decimal"
          defaultValue={shown(to, scale)}
          placeholder="til"
          aria-label={`${label} til`}
        />
      </div>
    </fieldset>
  );
}

// The less common filters start folded away unless one of them is in use.
const advancedFilters = (f: SearchFilters) =>
  [
    f.ppmMin,
    f.ppmMax,
    f.builtMin,
    f.builtMax,
    f.floorMin,
    f.floorMax,
    f.daysMin,
    f.daysMax,
    f.bedroomsMin,
    f.reductionsMin,
    f.estMin,
    f.estMax,
    f.assessMin,
    f.assessMax,
  ].some((v) => v !== null) ||
  f.belowEstimate ||
  f.nearbySale ||
  f.investigate ||
  f.longListed ||
  f.multipleReductions ||
  f.recentCut ||
  f.includeUnknown;

const renovationFilters = (f: SearchFilters) =>
  f.renovation.works.length > 0 ||
  f.renovation.major ||
  f.renovation.unknownHistory ||
  f.maintenance !== null;

// Major parts at their typical service life by age (D30), compactly.
function dueText(due: DuePart[]) {
  const now = due.filter((d) => d.inYears <= 0);
  const soon = due.filter((d) => d.inYears > 0);
  const names = (list: DuePart[]) =>
    list.map((d) => RENOVATION_GROUPS[d.group].short).join(", ");
  const head =
    now.length === MAINTENANCE_PARTS.length
      ? "Allir helstu byggingarhlutar komnir á endingartíma skv. aldri"
      : now.length
        ? `Á endingartíma skv. aldri: ${names(now)}`
        : "";
  const tail = soon.length
    ? `${head ? "; " : "Skv. aldri "}innan ${DUE_SOON_YEARS} ára: ${names(soon)}`
    : "";
  return head + tail;
}

// §12: one choice per kind of work; unknown history is never "not renovated".
function RenovationFields({ f }: { f: SearchFilters }) {
  const chosen = (g: RenovationGroup) =>
    f.renovation.works.find((w) => w.group === g);
  return (
    <details
      className={styles.more}
      open={renovationFilters(f)}
      data-testid="renovation-filters"
    >
      <summary>Framkvæmdasaga og viðhald</summary>
      <p className="micro">
        Framkvæmdir sem fundust í auglýsingum eða voru skráðar og staðfestar.
        Eign án upplýsinga telst óþekkt, ekki óendurnýjuð; hakaðu við „Taka með
        eignir þar sem gögn vantar“ til að sjá þær líka.
      </p>
      <div className={styles.moreGrid}>
        {(Object.keys(RENOVATION_GROUPS) as RenovationGroup[]).map((g) => {
          const c = chosen(g);
          return (
            <label key={g}>
              {RENOVATION_GROUPS[g].label}
              <select
                name="framkv"
                defaultValue={c ? `${g}:${c.years}` : ""}
                aria-label={RENOVATION_GROUPS[g].label}
              >
                <option value="">Skiptir ekki máli</option>
                {RENOVATION_YEARS.map((y) => (
                  <option key={y} value={`${g}:${y}`}>
                    {y ? `síðustu ${y} ár` : "einhvern tíma"}
                  </option>
                ))}
              </select>
            </label>
          );
        })}
        <label className={styles.wide}>
          Áætluð viðhaldsþörf
          <select name="vidhald" defaultValue={f.maintenance ?? ""}>
            <option value="">Skiptir ekki máli</option>
            {(
              Object.entries(MAINTENANCE_LEVELS) as [
                keyof typeof MAINTENANCE_LEVELS,
                (typeof MAINTENANCE_LEVELS)[keyof typeof MAINTENANCE_LEVELS],
              ][]
            ).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}: {v.long.toLowerCase()}
              </option>
            ))}
          </select>
          <small className="micro">
            Áætlað út frá byggingarári og skráðum framkvæmdum á móti almennum
            forsendum um endingartíma, ekki kostnaði; helstu byggingarhlutar eru
            þak, gluggar, lagnir, dren, ytra byrði, rafmagn og hitakerfi.
            Framkvæmdir sem enginn hefur skráð gera þörfina minni en hér sýnist.
          </small>
        </label>
        <fieldset className={styles.wide}>
          <legend>Nánar</legend>
          <div className={styles.checks}>
            <label>
              <input
                type="checkbox"
                name="framkv_helstu"
                value="1"
                defaultChecked={f.renovation.major}
              />
              Helstu framkvæmdir að baki (þak, gluggar og lagnir síðustu{" "}
              {MAJOR_WORKS_YEARS} ár)
            </label>
            <label>
              <input
                type="checkbox"
                name="framkv_othekkt"
                value="1"
                defaultChecked={f.renovation.unknownHistory}
              />
              Óþekkt framkvæmdasaga
            </label>
            <label>
              <input
                type="checkbox"
                name="framkv_stadfest"
                value="1"
                defaultChecked={f.renovation.verifiedOnly}
              />
              Aðeins staðfestar upplýsingar
            </label>
          </div>
        </fieldset>
      </div>
    </details>
  );
}

function SearchForm({
  f,
  municipalities,
}: {
  f: SearchFilters;
  municipalities: string[];
}) {
  return (
    <form
      className={`panel ${styles.form}`}
      action="/auglysingar"
      method="get"
      role="search"
      aria-label="Leit í auglýsingum"
    >
      <label>
        Póstnúmer
        <input
          name="pnr"
          defaultValue={f.postcodes.join(", ")}
          placeholder="t.d. 101, 105"
        />
      </label>
      <label>
        Sveitarfélag
        <select name="sveitarfelag" defaultValue={f.municipality ?? ""}>
          <option value="">Öll</option>
          {municipalities.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      </label>
      <label>
        Gata
        <input
          name="gata"
          defaultValue={f.street ?? ""}
          placeholder="upphaf götuheitis"
        />
      </label>
      <fieldset className={styles.wide} data-testid="place-filter">
        <legend>Fjarlægð frá stað</legend>
        <div className={styles.pair}>
          <input
            name="stadur"
            defaultValue={f.area?.kind === "circle" ? (f.place ?? "") : ""}
            placeholder="heimilisfang eða gata, t.d. Búðagerði 7"
            aria-label="Staður"
          />
          <select
            name="fjarlaegd"
            aria-label="Fjarlægð"
            defaultValue={String(
              f.area?.kind === "circle" ? f.area.radius : 500,
            )}
          >
            {(f.area?.kind === "circle" && !PLACE_RADII.includes(f.area.radius)
              ? [f.area.radius, ...PLACE_RADII]
              : PLACE_RADII
            ).map((r) => (
              <option key={r} value={r}>
                innan {r < 1000 ? `${r} m` : `${r / 1000} km`}
              </option>
            ))}
          </select>
        </div>
        {f.area?.kind === "polygon" && (
          <small>
            Teiknað svæði á korti er virkt
            <input type="hidden" name="svaedi" value={areaParam(f.area)} />{" "}
            (staður hér kemur í stað þess).
          </small>
        )}
      </fieldset>
      <label>
        Staða
        <select name="stada" defaultValue={f.status}>
          {Object.entries(STATUSES).map(([k, s]) => (
            <option key={k} value={k}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      <fieldset className={styles.wide}>
        <legend>Tegund eignar</legend>
        <div className={styles.checks}>
          {PROPERTY_TYPES.map((t) => (
            <label key={t}>
              <input
                type="checkbox"
                name="tegund"
                value={t}
                defaultChecked={f.types.includes(t)}
              />
              {TYPE_LABEL[t]}
            </label>
          ))}
        </div>
      </fieldset>
      <Range
        label="Ásett verð (m.kr.)"
        from={f.priceMin}
        to={f.priceMax}
        names={["verd_fra", "verd_til"]}
        scale={1e6}
      />
      <Range
        label="Stærð (m²)"
        from={f.areaMin}
        to={f.areaMax}
        names={["fm_fra", "fm_til"]}
      />
      <fieldset className={styles.wide} data-testid="feature-filter">
        <legend>
          Eiginleikar (merktir í auglýsingu eða nefndir í lýsingu)
        </legend>
        <div className={styles.checks}>
          {(Object.entries(FEATURES) as [FeatureKey, string][]).map(
            ([k, label]) => (
              <label key={k}>
                <input
                  type="checkbox"
                  name="eiginleiki"
                  value={k}
                  defaultChecked={f.features.includes(k)}
                />
                {label}
              </label>
            ),
          )}
        </div>
      </fieldset>
      <label>
        Röðun
        <select name="rada" defaultValue={f.sort}>
          {Object.entries(SORTS).map(([k, s]) => (
            <option key={k} value={k}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      <details className={styles.more} open={advancedFilters(f)}>
        <summary>Fleiri síur</summary>
        <div className={styles.moreGrid}>
          <Range
            label="Fermetraverð (þús. kr./m²)"
            from={f.ppmMin}
            to={f.ppmMax}
            names={["fmverd_fra", "fmverd_til"]}
            scale={1e3}
          />
          <Range
            label="Byggingarár"
            from={f.builtMin}
            to={f.builtMax}
            names={["ar_fra", "ar_til"]}
          />
          <Range
            label="Hæð (0 = kjallari, 1 = 1. hæð)"
            from={f.floorMin}
            to={f.floorMax}
            names={["haed_fra", "haed_til"]}
          />
          <Range
            label="Áætlað markaðsverð (m.kr.)"
            from={f.estMin}
            to={f.estMax}
            names={["mat_fra", "mat_til"]}
            scale={1e6}
          />
          <Range
            label="Fasteignamat (m.kr.)"
            from={f.assessMin}
            to={f.assessMax}
            names={["fmat_fra", "fmat_til"]}
            scale={1e6}
          />
          <Range
            label="Dagar á markaði"
            from={f.daysMin}
            to={f.daysMax}
            names={["dagar_fra", "dagar_til"]}
          />
          <label>
            Svefnherbergi, minnst
            <input
              name="svefnh"
              inputMode="numeric"
              defaultValue={shown(f.bedroomsMin)}
            />
          </label>
          <label>
            Verðlækkanir, minnst
            <input
              name="laekkanir"
              inputMode="numeric"
              defaultValue={shown(f.reductionsMin)}
            />
          </label>
          <fieldset className={styles.wide}>
            <legend>Nánar</legend>
            <div className={styles.checks}>
              <label>
                <input
                  type="checkbox"
                  name="yfir90"
                  value="1"
                  defaultChecked={f.longListed}
                />
                Lengur en {LONG_LISTED_DAYS} daga á markaði
              </label>
              <label>
                <input
                  type="checkbox"
                  name="margar"
                  value="1"
                  defaultChecked={f.multipleReductions}
                />
                Lækkuð oftar en einu sinni
              </label>
              <label>
                <input
                  type="checkbox"
                  name="nyleg"
                  value="1"
                  defaultChecked={f.recentCut}
                />
                Lækkuð um {LARGE_CUT_PCT} % eða meira síðustu {RECENT_DAYS} daga
              </label>
              <label>
                <input
                  type="checkbox"
                  name="undir_mati"
                  value="1"
                  defaultChecked={f.belowEstimate}
                />
                Ásett verð undir áætluðu markaðsverði
              </label>
              <label>
                <input
                  type="checkbox"
                  name="sala_husi"
                  value="1"
                  defaultChecked={f.nearbySale}
                />
                Önnur eign í sama húsi seld síðustu {NEARBY_SALE_DAYS} daga
              </label>
              <label>
                <input
                  type="checkbox"
                  name="athuga"
                  value="1"
                  defaultChecked={f.investigate}
                />
                Þarfnast nánari skoðunar (stærð víkur {AREA_MISMATCH_PCT} % eða
                meira frá fasteignaskrá, eða ásett verð {ESTIMATE_GAP_PCT} % eða
                meira frá áætluðu verði)
              </label>
              <label>
                <input
                  type="checkbox"
                  name="othekkt"
                  value="1"
                  defaultChecked={f.includeUnknown}
                />
                Taka með eignir þar sem gögn vantar
              </label>
            </div>
          </fieldset>
        </div>
      </details>
      <RenovationFields f={f} />
      {f.view !== "listi" && <input type="hidden" name="synd" value={f.view} />}
      <div className={styles.actions}>
        <button className={styles.primary} type="submit">
          Leita
        </button>
        <Link href="/auglysingar">Hreinsa síur</Link>
      </div>
    </form>
  );
}

// The unit's latest estimate (analytics.property_valuations), or for an
// advertisement not matched to a registered unit the estimate from its own
// facts (analytics.listing_valuations, D43), next to the asking price; never
// shown as a bargain.
function Estimate({ r }: { r: SearchRow }) {
  if (r.estimate === null)
    return (
      <span
        title={
          r.fastnum
            ? "Of fáar sambærilegar sölur eða upplýsingar vantar í skrá"
            : "Upplýsingar vantar í auglýsingu (stærð, herbergi eða byggingarár) eða of fáar sambærilegar sölur"
        }
      >
        —
      </span>
    );
  return (
    <>
      <span
        title={
          r.estimateLow !== null && r.estimateHigh !== null
            ? `Bil ${num(r.estimateLow)}–${num(r.estimateHigh)} kr.${r.estimateOn ? `, reiknað ${date(r.estimateOn)}` : ""}${r.estimateBasis === "listing" ? ". Metið út frá upplýsingum í auglýsingunni." : ""}`
            : undefined
        }
      >
        {num(r.estimate)} kr.
      </span>
      {r.estimateBasis === "listing" && <small>út frá auglýsingu</small>}
      {r.askVsEstimatePct !== null && (
        <small>ásett verð {percent(r.askVsEstimatePct)} miðað við mat</small>
      )}
      {r.assessment !== null && (
        <small>fasteignamat {num(r.assessment)} kr.</small>
      )}
    </>
  );
}

function Days({ r }: { r: SearchRow }) {
  return r.daysKnown ? (
    <>{num(r.days)}</>
  ) : (
    <span title="Var þegar í auglýsingu þegar söfnun hófst; raunverulegur fjöldi daga er óþekktur">
      ≥ {num(r.days)}
    </span>
  );
}

function Results({ rows }: { rows: SearchRow[] }) {
  return (
    <div className={`panel ${styles.results}`}>
      <div className={`table-wrap ${styles.table}`}>
        <table data-testid="listing-results">
          <thead>
            <tr>
              <th scope="col">Eign</th>
              <th scope="col">Tegund</th>
              <th scope="col">Stærð</th>
              <th scope="col">Ásett verð</th>
              <th scope="col">Kr./m²</th>
              <th scope="col">Áætlað verð</th>
              <th scope="col">Byggt</th>
              <th scope="col">Dagar</th>
              <th scope="col">Verðlækkanir</th>
              <th scope="col">Staða</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.listingId}>
                <td>
                  <Link
                    className={adStyles.thumb}
                    href={`/auglysingar/${r.listingId}`}
                    tabIndex={-1}
                    aria-hidden
                  >
                    {r.photo && (
                      <img
                        src={r.photo}
                        alt=""
                        loading="lazy"
                        referrerPolicy="no-referrer"
                      />
                    )}
                  </Link>
                  <Link
                    href={`/auglysingar/${r.listingId}`}
                    data-testid="ad-link"
                  >
                    {r.address}
                  </Link>
                  {r.ads > 1 && (
                    <span
                      className={styles.badge}
                      title="Sama eign í fleiri en einni auglýsingu; talin einu sinni"
                    >
                      {num(r.ads)} auglýsingar
                    </span>
                  )}
                  {investigationReasons(r).length > 0 && (
                    <small data-testid="investigate">
                      Athugið: {investigationReasons(r).join("; ")}
                    </small>
                  )}
                  {r.maintenanceDue && r.maintenanceDue.length > 0 && (
                    <small data-testid="maintenance-due">
                      {dueText(r.maintenanceDue)}
                    </small>
                  )}
                  {r.renovations.length > 0 && (
                    <small data-testid="known-works">
                      Framkvæmdir:{" "}
                      {r.renovations
                        .map(
                          (w) =>
                            `${COMPONENT[w.component as keyof typeof COMPONENT] ?? w.component}${w.year ? ` ${w.year}` : ""}${w.verified ? " (staðfest)" : ""}`,
                        )
                        .join(", ")}
                    </small>
                  )}
                  <small>
                    {[r.postcode, r.municipality].filter(Boolean).join(" ")}
                    {r.agency ? ` · ${r.agency}` : ""}
                    {r.fastnum && (
                      <>
                        {" · "}
                        <Link href={`/eign/${r.fastnum}`}>eignin</Link>
                      </>
                    )}
                    {r.url && (
                      <>
                        {" · "}
                        <a
                          href={r.url}
                          rel="noreferrer nofollow"
                          target="_blank"
                        >
                          fasteignir.is
                        </a>
                      </>
                    )}
                  </small>
                </td>
                <td>{r.typeLabel}</td>
                <td>{r.areaM2 === null ? "—" : `${num(r.areaM2)} m²`}</td>
                <td>
                  {r.price === null ? "Verð ekki gefið" : `${num(r.price)} kr.`}
                  {r.originalPrice !== null &&
                    r.price !== null &&
                    r.originalPrice !== r.price && (
                      <small>áður {num(r.originalPrice)} kr.</small>
                    )}
                </td>
                <td>
                  {r.pricePerM2 === null ? "—" : `${num(r.pricePerM2)} kr.`}
                </td>
                <td>
                  <Estimate r={r} />
                </td>
                <td>
                  {r.builtYear === null ? "—" : year(r.builtYear)}
                  {r.builtYearSource === "address" && <small>húsið</small>}
                </td>
                <td>
                  <Days r={r} />
                </td>
                <td>
                  {num(r.reductions)}
                  {r.reducedPct !== null && r.reducedPct > 0 ? (
                    <small>{percent(-r.reducedPct)} alls</small>
                  ) : (
                    !r.daysKnown && <small>síðan {date(r.firstSeen)}</small>
                  )}
                </td>
                <td>
                  {STATUS_LABEL[r.status] ?? r.status}
                  {r.status === "sold_confirmed" &&
                    r.soldPrice !== null &&
                    r.soldDate && (
                      <small>
                        kaupverð {num(r.soldPrice)} kr. ({date(r.soldDate)})
                      </small>
                    )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// Photo cards (synd=myndir): the advertisements as a buyer browses them.
function Cards({ rows }: { rows: SearchRow[] }) {
  return (
    <ul className={adStyles.cards} data-testid="listing-cards">
      {rows.map((r) => (
        <li key={r.listingId}>
          <Link
            className={`panel ${adStyles.card}`}
            href={`/auglysingar/${r.listingId}`}
          >
            <div className={adStyles.cardImage}>
              {r.photo ? (
                <>
                  <img
                    src={r.photo}
                    alt=""
                    loading="lazy"
                    referrerPolicy="no-referrer"
                  />
                  {r.photoCount > 1 && <span>{num(r.photoCount)} myndir</span>}
                </>
              ) : (
                <span className={adStyles.noPhoto}>Engin mynd</span>
              )}
            </div>
            <div className={adStyles.cardBody}>
              <strong>{r.address.replace(/,\s*\d{3}(?:\s.*)?$/u, "")}</strong>
              <span>
                {[r.postcode, r.municipality].filter(Boolean).join(" ")} ·{" "}
                {r.typeLabel}
              </span>
              <span>
                {r.areaM2 === null ? "—" : `${num(r.areaM2)} m²`}
                {r.rooms !== null ? ` · ${num(r.rooms)} herb.` : ""}
                {r.builtYear !== null ? ` · byggt ${year(r.builtYear)}` : ""}
              </span>
              <span className={adStyles.cardPrice}>
                {r.price === null ? "Verð ekki gefið" : `${num(r.price)} kr.`}
              </span>
              <small>
                {r.daysKnown ? num(r.days) : `≥ ${num(r.days)}`} dagar á markaði
                {r.reductions > 0
                  ? ` · ${num(r.reductions)} ${r.reductions === 1 ? "verðlækkun" : "verðlækkanir"}`
                  : ""}
                {r.status !== "active"
                  ? ` · ${STATUS_LABEL[r.status] ?? r.status}`
                  : ""}
              </small>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function points(rows: SearchRow[]): ListingPoint[] {
  return rows
    .filter(
      (r) => r.lat !== null && r.lon !== null && r.source === "listings_visir",
    )
    .map((r) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [r.lon!, r.lat!] },
      properties: {
        id: r.providerListingId,
        address: r.address,
        place: [r.postcode, r.municipality].filter(Boolean).join(" "),
        category: r.typeLabel,
        price: r.price,
        size: r.areaM2,
        rooms: r.rooms,
        ppm: r.pricePerM2,
        vsMedian: null,
        image: r.photo,
        href: `/auglysingar/${r.listingId}`,
      },
    }));
}

export default async function ListingSearchPage({ searchParams }: Props) {
  await connection(); // per request, also in a build without DATABASE_URL
  // A copy: the place lookup below rewrites it.
  const params: Record<string, string | string[] | undefined> = {
    ...(await searchParams),
  };
  if (!databaseConfigured())
    return (
      <main id="main" className="insight-page">
        <h1>Auglýsingasafn</h1>
        <p className="notice">
          Auglýsingasafnið les úr gagnagrunni sem er ekki tengdur þessari
          uppsetningu. <Link href="/eignaleit">Eignaleit</Link> sýnir eignir sem
          eru til sölu núna.
        </p>
      </main>
    );
  // The advertisement archive comes from an unlicensed source (Vísir public
  // search, docs/DATA_SOURCES.md), so it is shown to signed-in users only.
  await requireUser("/auglysingar");
  // A submitted form carries `fjarlaegd`: resolve the typed place to a circle
  // (links and saved searches carry the circle itself in `svaedi`).
  let placeError: string | null = null;
  if (params.fjarlaegd !== undefined) {
    const one = (v: string | string[] | undefined) =>
      (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
    const text = one(params.stadur);
    const radius = Number(one(params.fjarlaegd));
    const { fjarlaegd: _, ...rest } = params;
    void _;
    if (text) {
      const r = await resolvePlace(getPool(), text).catch(() => ({
        ok: false as const,
        error: "Ekki tókst að fletta upp staðnum.",
      }));
      if (r.ok) {
        rest.svaedi = areaParam({
          kind: "circle",
          center: r.center,
          radius: PLACE_RADII.includes(radius) ? radius : 500,
        });
        rest.stadur = r.label;
      } else {
        placeError = r.error;
        delete rest.stadur;
      }
    } else {
      delete rest.stadur;
      if (one(rest.svaedi).startsWith("c:")) delete rest.svaedi;
    }
    // Resolved (or cleared): continue at the canonical, shareable URL.
    if (!placeError)
      redirect(`/auglysingar?${searchQuery(parseSearch(rest).filters)}`);
    Object.keys(params).forEach((k) => delete params[k]);
    Object.assign(params, rest);
  }
  const parsed = parseSearch(params);
  const f = parsed.filters;
  const errors = placeError ? [placeError, ...parsed.errors] : parsed.errors;
  let data;
  try {
    data = await readOnly(getPool(), async (c) => ({
      window: await listingWindow(c),
      options: await searchOptions(c),
      result: await searchListings(c, f),
    }));
  } catch (e) {
    console.error(
      JSON.stringify({
        level: "error",
        msg: "listing search failed",
        error: (e as Error).message,
      }),
    );
    return (
      <main id="main" className="insight-page">
        <h1>Auglýsingasafn</h1>
        <p className="notice" role="alert">
          Ekki tókst að leita í auglýsingum. Reyndu aftur eftir smástund.
        </p>
      </main>
    );
  }
  const { window: w, options, result } = data;
  const span = w ? observationSpan(w.startedAt, w.lastSeenAt) : null;
  const filtersOn = activeFilterCount(f);
  const mapPoints = f.view === "kort" ? points(result.rows) : [];
  return (
    <main id="main" className="insight-page">
      <span className="eyebrow">ÁSETT VERÐ · SÖLUAUGLÝSINGAR</span>
      <h1>Auglýsingasafn</h1>
      <p className="intro">
        Ítarleg leit í öllum söluauglýsingum sem við höfum safnað, með
        verðbreytingum, dögum á markaði og byggingarári úr fasteignaskrá HMS.
        Sama eign hjá fleiri en einni fasteignasölu birtist einu sinni.
      </p>
      {w && span ? (
        <p className="notice" data-testid="observation-window">
          Söfnun hófst <strong>{date(w.startedAt)}</strong>; síðast sótt{" "}
          {date(w.lastSeenAt)} ({span.text} af gögnum). Dagar á markaði miðast
          við hvenær við sáum auglýsingu fyrst. „≥“ merkir að eignin var þegar
          auglýst þegar söfnun hófst, svo raunverulegur tími er lengri og fyrri
          verðlækkanir óþekktar.
        </p>
      ) : (
        <p className="notice">Engum auglýsingum hefur verið safnað enn.</p>
      )}

      <SearchForm f={f} municipalities={options.municipalities} />
      {errors.length > 0 && (
        <div
          className={`notice ${styles.errors}`}
          role="alert"
          data-testid="search-errors"
        >
          {errors.map((e) => (
            <div key={e}>{e}</div>
          ))}
        </div>
      )}

      <div className={styles.summary}>
        <p role="status" data-testid="result-summary">
          <strong>{num(result.total)}</strong>{" "}
          {result.total === 1 ? "eign" : "eignir"} ({num(result.ads)}{" "}
          {result.ads === 1 ? "auglýsing" : "auglýsingar"})
          {filtersOn > 0 &&
            ` · ${num(filtersOn)} ${filtersOn === 1 ? "sía" : "síur"}`}
          {result.unknown > 0 &&
            (f.includeUnknown ? (
              <>
                {" "}
                · þar af {num(result.unknown)} þar sem gögn vantar til að skera
                úr
              </>
            ) : (
              <>
                {" "}
                · {num(result.unknown)} til viðbótar gætu passað en gögn vantar
                (
                <Link
                  href={`/auglysingar?${searchQuery(f, { includeUnknown: true, page: 1 })}`}
                >
                  taka þær með
                </Link>
                )
              </>
            ))}
        </p>
        <nav className={styles.selectors} aria-label="Birting">
          <div>
            <Link
              className={styles.choice}
              aria-current={f.view === "listi" ? "true" : undefined}
              href={`/auglysingar?${searchQuery(f, { view: "listi", page: 1 })}`}
            >
              Listi
            </Link>
            <Link
              className={styles.choice}
              aria-current={f.view === "kort" ? "true" : undefined}
              href={`/auglysingar?${searchQuery(f, { view: "kort", page: 1 })}`}
            >
              Kort
            </Link>
            <Link
              className={styles.choice}
              aria-current={f.view === "myndir" ? "true" : undefined}
              href={`/auglysingar?${searchQuery(f, { view: "myndir", page: 1 })}`}
            >
              Myndir
            </Link>
          </div>
        </nav>
      </div>

      {filtersOn > 0 ? (
        <SaveSearch
          searchKey={savedSearchKey(f)}
          description={describeSearch(f)}
        />
      ) : (
        <p className="micro">
          Veldu síur til að geta vistað leitina og fengið tilkynningar um nýjar
          auglýsingar sem passa við hana.
        </p>
      )}

      {f.view === "kort" ? (
        <>
          <div className={styles.map} data-testid="listing-map">
            <ListingSearchMap
              points={mapPoints}
              area={f.area}
              baseQuery={searchQuery(f, {
                area: null,
                place: null,
                page: 1,
                view: "listi",
              })}
            />
          </div>
          <p className="micro">
            Kortið sýnir {num(mapPoints.length)} af {num(result.total)} eignum;
            eignir án staðsetningar vantar
            {result.total > MAP_LIMIT
              ? ` (fyrstu ${num(MAP_LIMIT)} í valinni röð)`
              : ""}
            . Smelltu á punkt til að opna auglýsinguna með myndum og lýsingu.
          </p>
        </>
      ) : result.rows.length ? (
        <>
          {f.view === "myndir" ? (
            <Cards rows={result.rows} />
          ) : (
            <Results rows={result.rows} />
          )}
          {result.pages > 1 && (
            <nav className={styles.paging} aria-label="Síður">
              {result.page > 1 ? (
                <Link
                  href={`/auglysingar?${searchQuery(f, { page: result.page - 1 })}`}
                >
                  ← Fyrri
                </Link>
              ) : (
                <span />
              )}
              <span>
                Síða {num(result.page)} af {num(result.pages)}
              </span>
              {result.page < result.pages ? (
                <Link
                  href={`/auglysingar?${searchQuery(f, { page: result.page + 1 })}`}
                >
                  Næsta →
                </Link>
              ) : (
                <span />
              )}
            </nav>
          )}
          {result.total > PAGE_SIZE * result.pages && (
            <p className="micro">
              Aðeins fyrstu {num(PAGE_SIZE * result.pages)} niðurstöður eru
              birtar; þrengdu leitina til að sjá fleiri.
            </p>
          )}
        </>
      ) : (
        <p className="notice">Engin eign passar við leitina.</p>
      )}

      <p className="micro">
        Auglýsingar, myndir og lýsingar eru af fasteignir.visir.is og aðeins
        sýndar innskráðum notendum; myndirnar eru birtar beint af vef
        auglýsandans. Ásett verð úr auglýsingum, ekki kaupverð. Kaupverð kemur
        aðeins úr kaupskrá HMS. Áætlað verð er nýjasta mat íbúðarinnar úr
        þinglýstum sölum (sama aðferð og í <Link href="/verdmat">verðmati</Link>
        ), aðeins fyrir auglýsingar sem eru tengdar íbúð í fasteignaskrá. Það
        þekkir ekki ástand eða endurbætur, og ásett verð undir mati er ekki
        vísbending um góð kaup, aðeins ástæða til að skoða nánar. Byggingarár úr
        fasteignaskrá: íbúðarinnar ef auglýsingin er tengd henni, annars hússins
        (merkt „húsið“) ef allar íbúðir þess eru jafngamlar. Svefnherbergi og
        stærð eru eins og auglýsandi gefur upp. Eignir utan póstnúmera sem
        fylgst er með eru ekki sýndar.
      </p>
    </main>
  );
}
