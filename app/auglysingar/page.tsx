// Auglýsingasafn: advanced search over every collected advertisement
// (database only; MASTER_PROMPT §15). A plain GET form, validated on the
// server (lib/listing-search.ts), so every search is a shareable URL.
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { ListingSearchMap } from "@/components/listing-search-map";
import styles from "@/components/listing-market.module.css";
import type { ListingPoint } from "@/components/listings-map";
import { requireUser } from "@/lib/auth/session";
import { databaseConfigured, getPool } from "@/lib/db/pool";
import { date, num, percent, year } from "@/lib/format";
import { observationSpan, readOnly, TYPE_LABEL } from "@/lib/listing-analytics";
import {
  activeFilterCount,
  LARGE_CUT_PCT,
  LONG_LISTED_DAYS,
  MAP_LIMIT,
  PAGE_SIZE,
  parseSearch,
  PROPERTY_TYPES,
  RECENT_DAYS,
  searchListings,
  listingWindow,
  searchOptions,
  searchQuery,
  SORTS,
  STATUSES,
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
    f.daysMin,
    f.daysMax,
    f.bedroomsMin,
    f.reductionsMin,
  ].some((v) => v !== null) ||
  f.longListed ||
  f.multipleReductions ||
  f.recentCut ||
  f.includeUnknown;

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
      {f.view === "kort" && <input type="hidden" name="synd" value="kort" />}
      <div className={styles.actions}>
        <button className={styles.primary} type="submit">
          Leita
        </button>
        <Link href="/auglysingar">Hreinsa síur</Link>
      </div>
    </form>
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
                  {r.fastnum ? (
                    <Link href={`/eign/${r.fastnum}`}>{r.address}</Link>
                  ) : (
                    r.address
                  )}
                  {r.ads > 1 && (
                    <span
                      className={styles.badge}
                      title="Sama eign í fleiri en einni auglýsingu; talin einu sinni"
                    >
                      {num(r.ads)} auglýsingar
                    </span>
                  )}
                  <small>
                    {[r.postcode, r.municipality].filter(Boolean).join(" ")}
                    {r.agency ? ` · ${r.agency}` : ""}
                    {r.url && (
                      <>
                        {" · "}
                        <a
                          href={r.url}
                          rel="noreferrer nofollow"
                          target="_blank"
                        >
                          auglýsing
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
        image: null,
      },
    }));
}

export default async function ListingSearchPage({ searchParams }: Props) {
  await connection(); // per request, also in a build without DATABASE_URL
  const params = await searchParams;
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
  const { filters: f, errors } = parseSearch(params);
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
          </div>
        </nav>
      </div>

      {f.view === "kort" ? (
        <>
          <div className={styles.map} data-testid="listing-map">
            <ListingSearchMap points={mapPoints} />
          </div>
          <p className="micro">
            Kortið sýnir {num(mapPoints.length)} af {num(result.total)} eignum;
            eignir án staðsetningar vantar
            {result.total > MAP_LIMIT
              ? ` (fyrstu ${num(MAP_LIMIT)} í valinni röð)`
              : ""}
            . Smelltu á punkt til að opna auglýsinguna.
          </p>
        </>
      ) : result.rows.length ? (
        <>
          <Results rows={result.rows} />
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
        Ásett verð úr auglýsingum (fasteignir.visir.is), ekki kaupverð. Kaupverð
        kemur aðeins úr kaupskrá HMS. Byggingarár úr fasteignaskrá: íbúðarinnar
        ef auglýsingin er tengd henni, annars hússins (merkt „húsið“) ef allar
        íbúðir þess eru jafngamlar. Svefnherbergi og stærð eru eins og
        auglýsandi gefur upp. Eignir utan póstnúmera sem fylgst er með eru ekki
        sýndar.
      </p>
    </main>
  );
}
