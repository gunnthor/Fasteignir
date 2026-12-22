"use client";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import {
  ExternalLink,
  MapPin,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { date, money, num, percent, ppm } from "@/lib/format";
import { LISTING_SOURCE, typeLabels, type ListingType } from "@/lib/listings";
import {
  DEFAULT_LISTING_FILTERS,
  serializeListingFilters,
  type ListingFilters,
} from "@/lib/listing-filters";
import { syncUrl } from "./filter-bar";
import {
  comparisonColors,
  type Bounds,
  type ListingPoint,
} from "./listings-map";

const ListingsMap = dynamic(() => import("./listings-map"), {
  ssr: false,
  loading: () => <div className="map-loading">Hleð korti…</div>,
});

type Row = {
  id: string;
  address: string;
  postcode: string;
  town: string;
  category: string;
  type: ListingType;
  size: number | null;
  rooms: number | null;
  bedrooms: number | null;
  price: number | null;
  image: string | null;
  coordinates: [number, number] | null;
  firstSeen: string;
  // Only from the database (D28): the matched registered unit and our
  // advertisement page (D31).
  fastnum?: string | null;
  listingId?: number;
};
type Payload = {
  scrapedAt: string | null;
  partial: boolean;
  medians: Record<string, number>;
  listings: Row[];
};

const fold = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

const sorts: [ListingFilters["sort"], string][] = [
  ["new", "Nýjast"],
  ["price-asc", "Lægsta verð"],
  ["price-desc", "Hæsta verð"],
  ["ppm-asc", "Lægsta fermetraverð"],
  ["deal", "Mest undir miðgildi"],
];

export function ListingsExplorer({ initial }: { initial: ListingFilters }) {
  const [data, setData] = useState<Payload | null>(null),
    [error, setError] = useState(""),
    [filters, setFilters] = useState(initial),
    [bounds, setBounds] = useState<Bounds | null>(null),
    [highlighted, setHighlighted] = useState(""),
    [shown, setShown] = useState(40),
    [mobileFilters, setMobileFilters] = useState(false);

  useEffect(() => {
    fetch("/api/listings")
      .then((r) => (r.ok ? r.json() : Promise.reject(Error())))
      .then(setData)
      .catch(() => setError("Ekki tókst að sækja eignir til sölu."));
  }, []);
  useEffect(() => syncUrl(serializeListingFilters(filters)), [filters]);
  useEffect(() => setShown(40), [filters, bounds]);

  const update = <K extends keyof ListingFilters>(k: K, v: ListingFilters[K]) =>
    setFilters((f) => ({ ...f, [k]: v }));

  // Every listing enriched once: kr/m² and comparison with registered sales.
  const rows = useMemo(
    () =>
      (data?.listings ?? []).map((l) => {
        const ppmValue = l.price && l.size ? l.price / l.size : null,
          med = data?.medians[`${l.postcode}|${l.type}`],
          vsMedian = ppmValue && med ? (ppmValue / med - 1) * 100 : null;
        return {
          ...l,
          ppm: ppmValue,
          vsMedian,
          text: fold(`${l.address} ${l.postcode} ${l.town} ${l.category}`),
        };
      }),
    [data],
  );

  const matching = useMemo(() => {
    const words = fold(filters.q).split(/\s+/).filter(Boolean),
      minP = Number(filters.minPrice) * 1e6 || 0,
      maxP = Number(filters.maxPrice) * 1e6 || Infinity,
      minS = Number(filters.minSize) || 0,
      maxS = Number(filters.maxSize) || Infinity;
    return rows.filter(
      (l) =>
        (filters.type === "all" || l.type === filters.type) &&
        words.every((w) => l.text.includes(w)) &&
        (!minP && maxP === Infinity
          ? true
          : l.price != null && l.price >= minP && l.price <= maxP) &&
        (!minS && maxS === Infinity
          ? true
          : l.size != null && l.size >= minS && l.size <= maxS) &&
        (!filters.rooms ||
          (l.rooms != null &&
            (filters.rooms === 5 ? l.rooms >= 5 : l.rooms === filters.rooms))),
    );
  }, [rows, filters]);

  const points = useMemo<ListingPoint[]>(
    () =>
      matching
        .filter((l) => l.coordinates)
        .map((l) => ({
          type: "Feature",
          id: Number(l.id),
          geometry: { type: "Point", coordinates: l.coordinates! },
          properties: {
            id: l.id,
            address: l.address,
            place: `${l.postcode} ${l.town}`,
            category: l.category,
            price: l.price,
            size: l.size,
            rooms: l.rooms,
            ppm: l.ppm,
            vsMedian: l.vsMedian,
            image: l.image,
            href: l.listingId
              ? `/auglysingar/${l.listingId}`
              : l.fastnum
                ? `/eign/${l.fastnum}`
                : null,
          },
        })),
    [matching],
  );

  const listed = useMemo(() => {
    const inside = (c: [number, number] | null) =>
      !!c &&
      !!bounds &&
      c[0] >= bounds[0] &&
      c[0] <= bounds[2] &&
      c[1] >= bounds[1] &&
      c[1] <= bounds[3];
    const list =
      filters.inView && bounds
        ? matching.filter((l) => inside(l.coordinates))
        : matching;
    const key = {
      new: (l: (typeof list)[number]) => -Number(l.id),
      "price-asc": (l: (typeof list)[number]) => l.price ?? Infinity,
      "price-desc": (l: (typeof list)[number]) => -(l.price ?? -Infinity),
      "ppm-asc": (l: (typeof list)[number]) => l.ppm ?? Infinity,
      deal: (l: (typeof list)[number]) => l.vsMedian ?? Infinity,
    }[filters.sort];
    return [...list].sort((a, b) => key(a) - key(b));
  }, [matching, bounds, filters.inView, filters.sort]);

  const unlocated = matching.length - points.length;
  const fitKey = filters.q.trim() ? `${filters.q}|${filters.type}` : "";

  const controls = (
    <>
      <div className="control-title">
        <span className="eyebrow">EIGNIR TIL SÖLU · VÍSIR</span>
        <SlidersHorizontal size={17} />
      </div>
      <h1>Eignaleit</h1>
      <p className="intro">
        Eignir sem eru auglýstar til sölu núna. Færðu kortið til að leita á
        svæði.
      </p>
      <div className="divider" />
      <label className="field-label" htmlFor="listing-type">
        Tegund eignar
      </label>
      <select
        id="listing-type"
        value={filters.type}
        onChange={(e) =>
          update("type", e.target.value as ListingFilters["type"])
        }
      >
        <option value="all">Allar tegundir</option>
        {Object.entries(typeLabels).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
      <span className="field-label">Verð (m.kr.)</span>
      <div className="range">
        <label>
          Frá
          <input
            inputMode="numeric"
            aria-label="Lágmarksverð í milljónum"
            placeholder="0"
            value={filters.minPrice}
            onChange={(e) =>
              update("minPrice", e.target.value.replace(/[^\d.]/g, ""))
            }
          />
        </label>
        <label>
          Til
          <input
            inputMode="numeric"
            aria-label="Hámarksverð í milljónum"
            placeholder="∞"
            value={filters.maxPrice}
            onChange={(e) =>
              update("maxPrice", e.target.value.replace(/[^\d.]/g, ""))
            }
          />
        </label>
      </div>
      <span className="field-label">Stærð (m²)</span>
      <div className="range">
        <label>
          Frá
          <input
            inputMode="numeric"
            aria-label="Lágmarksstærð"
            placeholder="0"
            value={filters.minSize}
            onChange={(e) =>
              update("minSize", e.target.value.replace(/[^\d.]/g, ""))
            }
          />
        </label>
        <label>
          Til
          <input
            inputMode="numeric"
            aria-label="Hámarksstærð"
            placeholder="∞"
            value={filters.maxSize}
            onChange={(e) =>
              update("maxSize", e.target.value.replace(/[^\d.]/g, ""))
            }
          />
        </label>
      </div>
      <span className="field-label">Herbergi</span>
      <div className="segmented">
        {[0, 1, 2, 3, 4, 5].map((r) => (
          <button
            key={r}
            aria-pressed={filters.rooms === r}
            className={filters.rooms === r ? "active" : ""}
            onClick={() => update("rooms", r)}
          >
            {r === 0 ? "Öll" : r === 5 ? "5+" : r}
          </button>
        ))}
      </div>
      <div className="divider" />
      <label className="switch-row">
        <span>Aðeins eignir á kortasvæði</span>
        <input
          type="checkbox"
          checked={filters.inView}
          onChange={(e) => update("inView", e.target.checked)}
        />
      </label>
      <button
        className="advanced-button"
        onClick={() => setFilters({ ...DEFAULT_LISTING_FILTERS })}
      >
        Hreinsa síur
      </button>
      <div className="map-legend listing-legend">
        <strong>Fermetraverð miðað við seldar eignir</strong>
        <ul>
          <li>
            <span style={{ background: comparisonColors.below }} /> Undir
            miðgildi póstnúmers
          </li>
          <li>
            <span style={{ background: comparisonColors.near }} /> Nálægt
            miðgildi (±7,5%)
          </li>
          <li>
            <span style={{ background: comparisonColors.above }} /> Yfir
            miðgildi
          </li>
          <li>
            <span style={{ background: comparisonColors.unknown }} /> Ekki
            samanburðarhæft
          </li>
        </ul>
        <small>Miðgildi kaupsamninga HMS síðustu 12 mánuði, sama tegund.</small>
      </div>
      <p className="micro">
        Heimild: fasteignir.visir.is
        {data?.scrapedAt ? `, sótt ${date(data.scrapedAt)}` : ""}. Ásett verð,
        ekki kaupverð — eignir geta verið seldar eða teknar úr sölu síðan.
        Staðsetning úr Staðfangaskrá HMS eða af auglýsingu.
      </p>
    </>
  );

  return (
    <main id="main" className="explorer listings-page">
      <div className="search-bar">
        <Search size={19} />
        <input
          aria-label="Leita að götu, póstnúmeri eða bæ"
          placeholder="Leita að götu, póstnúmeri eða bæ"
          value={filters.q}
          onChange={(e) => update("q", e.target.value)}
        />
        {filters.q && (
          <button
            className="icon-button"
            aria-label="Hreinsa leit"
            onClick={() => update("q", "")}
          >
            <X size={16} />
          </button>
        )}
      </div>
      <button
        className="mobile-filter-button"
        onClick={() => setMobileFilters(!mobileFilters)}
      >
        <SlidersHorizontal size={17} /> Síur
      </button>
      <div className="map-wrapper">
        <ListingsMap
          points={points}
          highlighted={highlighted}
          fitKey={fitKey}
          onBounds={setBounds}
        />
      </div>
      <aside className={`controls panel ${mobileFilters ? "mobile-open" : ""}`}>
        {controls}
      </aside>
      {!data && !error && (
        <div className="loading-pill" role="status">
          <span className="spinner" /> Sæki eignir…
        </div>
      )}
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      <aside className="details panel listing-results" aria-live="polite">
        <div className="summary-heading">
          <span className="eyebrow">
            {filters.inView ? "Á KORTASVÆÐI" : "ALLAR NIÐURSTÖÐUR"}
          </span>
        </div>
        <div className="hero-stat">
          <strong data-testid="listing-count">{num(listed.length)}</strong>
          <small>
            {" "}
            eignir · {num(matching.length)} passa við síur af {num(rows.length)}{" "}
            á skrá
          </small>
        </div>
        {data && !data.listings.length && (
          <p className="notice">
            Engar eignir sóttar enn. Keyrðu <code>npm run listings</code> (eða
            samstillingu auglýsinga í gagnagrunni) til að sækja eignir til sölu.
          </p>
        )}
        {data?.partial && (
          <p className="notice">
            Aðeins hluti eigna var sóttur (prufukeyrsla).
          </p>
        )}
        {unlocated > 0 && filters.inView && (
          <p className="micro">
            {num(unlocated)} eignir án staðsetningar sjást aðeins ef slökkt er á
            „Aðeins eignir á kortasvæði“.
          </p>
        )}
        <div className="section-title">
          <h3>Eignir</h3>
          <select
            aria-label="Röðun"
            value={filters.sort}
            onChange={(e) =>
              update("sort", e.target.value as ListingFilters["sort"])
            }
          >
            {sorts.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <ul className="listing-list">
          {listed.slice(0, shown).map((l) => (
            <li
              key={l.id}
              onMouseEnter={() => setHighlighted(l.id)}
              onMouseLeave={() => setHighlighted("")}
            >
              <a
                className="listing-card"
                {...(l.listingId
                  ? { href: `/auglysingar/${l.listingId}` }
                  : {
                      href: `${LISTING_SOURCE}/property/${l.id}`,
                      target: "_blank",
                      rel: "noopener noreferrer",
                    })}
              >
                {l.image ? (
                  <img
                    src={l.image}
                    alt=""
                    loading="lazy"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <span className="listing-noimg">
                    <MapPin size={18} />
                  </span>
                )}
                <span className="listing-body">
                  <strong>{l.address}</strong>
                  <span>
                    {l.postcode} {l.town} · {l.category}
                  </span>
                  <span>
                    {l.size ? `${num(l.size)} m²` : "—"}
                    {l.rooms ? ` · ${l.rooms} herb.` : ""}
                    {l.bedrooms ? ` · ${l.bedrooms} svefnh.` : ""}
                  </span>
                  <span className="listing-price">
                    <b>{l.price ? money(l.price) : "Tilboð"}</b>
                    {l.ppm ? <span>{ppm(l.ppm)}</span> : null}
                    {l.vsMedian != null && (
                      <span
                        className={
                          l.vsMedian < -7.5
                            ? "below"
                            : l.vsMedian > 7.5
                              ? "above"
                              : ""
                        }
                        title="Ásett fermetraverð miðað við miðgildi seldra eigna í sama póstnúmeri"
                      >
                        {percent(l.vsMedian)}
                      </span>
                    )}
                  </span>
                  {!l.coordinates && (
                    <span className="micro">Staðsetning óþekkt</span>
                  )}
                </span>
                {!l.listingId && (
                  <ExternalLink size={14} className="listing-ext" aria-hidden />
                )}
              </a>
            </li>
          ))}
        </ul>
        {listed.length > shown && (
          <button
            className="advanced-button"
            onClick={() => setShown(shown + 40)}
          >
            Sýna fleiri ({num(listed.length - shown)} eftir)
          </button>
        )}
        {data && !!data.listings.length && !listed.length && (
          <p className="notice">
            Engar eignir passa. Færðu kortið eða rýmkaðu síurnar.
          </p>
        )}
      </aside>
    </main>
  );
}
