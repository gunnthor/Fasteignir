"use client";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  Search,
  SlidersHorizontal,
  ArrowUpRight,
  ChevronRight,
  MapPin,
  X,
  ArrowLeft,
  Info,
  Check,
  Layers,
  Calculator,
  Wallet,
  History,
  RotateCcw,
} from "lucide-react";
import { MUNICIPALITIES } from "@/lib/municipalities";
import type { Exploration, Sale, AreaStats } from "@/lib/types";
import {
  num,
  money,
  ppm,
  percent,
  date,
  districtName,
  strings,
  numberIS,
  sqm,
  year,
} from "@/lib/format";
import {
  metricLabels,
  metricFormat,
  breaks,
  palette,
  type Metric,
} from "./map-config";
import {
  DEFAULT_FILTERS as initial,
  DEFAULT_VIEW,
  PERIODS as periods,
  areaLabel,
  filterSummary,
  serializeFilters,
  serializeView,
  distributionLink,
  type View,
} from "@/lib/share";
import { SharePanel } from "./share";
import { SavedSearches } from "./saved-searches";
import { ExportMenu } from "./export-menu";
import { profileHref } from "@/lib/slugs";
import { locationNote, unitLabel } from "@/lib/units";
import {
  areasCsv,
  fileName,
  trendCsv,
  trendSvg,
  type ExportContext,
  type TrendKind,
} from "@/lib/exports";
import { PriceDistribution } from "./price-distribution";
import { PeriodDevelopment } from "./period-development";
import { MedianExplain } from "./explain";
import { syncUrl } from "./filter-bar";
const SalesMap = dynamic(() => import("./map"), {
  ssr: false,
  loading: () => <div className="map-loading">Hleð korti…</div>,
});
const TrendChart = dynamic(() => import("./chart").then((m) => m.TrendChart), {
  ssr: false,
  loading: () => <div className="chart skeleton" />,
});
// Areas listed before "Sýna öll", busiest first.
const AREAS = 10;
export function SaleCard({ sale }: { sale: Sale }) {
  return (
    <details className="sale-card">
      <summary>
        <span className="sale-icon">
          <MapPin size={17} />
        </span>
        <span className="sale-description">
          <strong>{sale.address}</strong>
          <span>
            {num(sale.area)} m² · {num(sale.rooms)} herb. · {date(sale.date)}
          </span>
        </span>
        <span className="sale-price">
          <strong>{money(sale.price)}</strong>
          <span>{ppm(sale.ppm)}</span>
        </span>
      </summary>
      <div className="sale-expanded">
        <p>
          {sale.type === "house" ? "Sérbýli" : "Fjölbýli"} · Byggt{" "}
          {year(sale.built)} · {sale.postcode} {sale.municipalityName}
        </p>
        <p>
          Fasteignamat við sölu: {money(sale.valuation)}
          <br />
          Kaupverð umfram mat:{" "}
          {sale.valuation
            ? percent((sale.price / sale.valuation - 1) * 100)
            : "—"}
        </p>
        {sale.unitCode !== undefined && <p>{unitLabel(sale.unitCode)}</p>}
        <p className="micro">{locationNote(sale)}</p>
        <small>Heimild: HMS Kaupskrá fasteigna · Færsla {sale.id}</small>
        <p className="sale-links">
          <Link href={distributionLink(sale)}>Hvar liggur verðið? →</Link>
          {/^[0-9]{7}$/.test(sale.propertyId) && (
            <>
              <Link href={`/eign/${sale.propertyId}`}>Sölusaga eignar →</Link>
              <Link href={`/verdmat?property=${sale.propertyId}`}>
                Verðmeta þessa eign →
              </Link>
            </>
          )}
        </p>
      </div>
    </details>
  );
}
export function Explorer({
  dashboard = false,
  initialView = DEFAULT_VIEW,
  extra = null,
}: {
  dashboard?: boolean;
  initialView?: View;
  // Server-rendered content after the market dashboard (database sections).
  extra?: React.ReactNode;
}) {
  const [filters, setFilters] = useState(initialView.filters),
    [q, setQ] = useState(initialView.q),
    [query, setQuery] = useState(initialView.q),
    [metric, setMetric] = useState<Metric>(initialView.metric),
    [data, setData] = useState<Exploration | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [advanced, setAdvanced] = useState(false),
    [allMonths, setAllMonths] = useState(false),
    [allAreas, setAllAreas] = useState(false),
    [points, setPoints] = useState(initialView.points),
    [mobileFilters, setMobileFilters] = useState(false),
    [mapLevel, setMapLevel] = useState(initialView.level),
    [tab, setTab] = useState<"district" | "postcode" | "municipality">(
      initialView.level,
    ),
    [dist, setDist] = useState(initialView.dist),
    [value, setValue] = useState(initialView.value);
  const view: View = {
    filters,
    q: query,
    metric,
    level: mapLevel,
    points,
    dist,
    value,
  };
  const changeDistribution = useCallback((m: View["dist"], v: string) => {
    setDist(m);
    setValue(v);
  }, []);
  // Restores a saved search in place.
  function applyView(v: View) {
    setFilters(v.filters);
    setQ(v.q);
    setQuery(v.q);
    setMetric(v.metric);
    setMapLevel(v.level);
    setTab(v.level);
    setPoints(v.points);
    setDist(v.dist);
    setValue(v.value);
  }
  const search = serializeView(view).toString();
  // Recent sales start collapsed to 8 for every new result.
  const [recentShown, setRecentShown] = useState(8);
  useEffect(() => setRecentShown(8), [data]);
  // Mirror the view into the address bar so any state can be shared or bookmarked.
  useEffect(() => syncUrl(search), [search]);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(q), 350);
    return () => clearTimeout(timer);
  }, [q]);
  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    setError("");
    if (filters.months === "custom" && (!filters.from || !filters.to)) {
      setLoading(false);
      setData(null);
      setError("Veldu upphafs- og lokadagsetningu.");
      return () => abort.abort();
    }
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(filters))
      if (v && !(k === "months" && v === "custom")) p.set(k, v);
    p.set("q", query);
    if (points || query) p.set("points", "1");
    fetch(`/api/explore?${p}`, { signal: abort.signal })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw Error(d.error);
        setData(d);
      })
      .catch((e) => {
        if (e.name !== "AbortError") {
          setError(e.message);
          setData(null);
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [filters, query, points]);
  function update(key: keyof typeof initial, value: string) {
    if (key === "postcode" || key === "municipality") setMapLevel("postcode");
    setFilters((f) => ({
      ...f,
      [key]: value,
      ...(key === "months" ? { from: "", to: "" } : {}),
      ...(key === "municipality" ? { postcode: "", district: "" } : {}),
      ...(key === "postcode" ? { district: "" } : {}),
    }));
  }
  // An address search names what was searched, within the selected area.
  const area = areaLabel(filters),
    selected = query
      ? `„${query}“${area === "Höfuðborgarsvæðið" ? "" : ` · ${area}`}`
      : area,
    // Every restriction besides area and period ("Allar íbúðir" is no restriction).
    activeFilters = filterSummary(filters).filter((f) => f !== "Allar íbúðir");
  const compositionArea = filters.district
      ? `district:${filters.district}`
      : filters.postcode
        ? `postcode:${filters.postcode}`
        : filters.municipality
          ? `municipality:${filters.municipality}`
          : "",
    compositionHref = `/samsetning?${new URLSearchParams({
      ...(compositionArea ? { area: compositionArea } : {}),
      ...(filters.type !== "all" ? { type: filters.type } : {}),
    })}`;
  const exportContext: ExportContext | null = data && {
    area: selected,
    from: data.from,
    to: data.to,
    filters: filterSummary(filters, query),
    downloadedAt: data.downloadedAt,
    count: data.summary.count,
    incomplete: data.incomplete.map((m) => m.month),
  };
  const trendExport = (kind: TrendKind) =>
    exportContext && (
      <ExportMenu
        name={(ext) =>
          fileName(
            exportContext,
            kind === "volume"
              ? "fjoldi"
              : kind === "area"
                ? "staerd"
                : "verd-m2",
            ext,
          )
        }
        svg={(theme) => trendSvg(data!.trend, kind, exportContext, theme)}
        csv={() => trendCsv(data!.trend, exportContext)}
      />
    );
  const areaList = data
    ? tab === "district"
      ? data.areas
      : tab === "postcode"
        ? data.postcodes
        : data.municipalities
    : [];
  const cutoffs = data
    ? breaks(mapLevel === "postcode" ? data.postcodes : data.areas, metric)
    : [];
  function choose(a: AreaStats) {
    setMapLevel(a.kind === "district" ? "district" : "postcode");
    setFilters((f) => ({
      ...f,
      district: a.kind === "district" ? a.id : "",
      postcode: a.kind === "postcode" ? a.id : "",
      municipality:
        a.kind === "municipality"
          ? a.id
          : a.kind === "district"
            ? "0000"
            : f.municipality,
    }));
  }
  // What Fasteign is and where to start. Shown in the filter panel on wide
  // screens and at the top of the results sheet on narrow ones.
  const homeIntro = (
    <div className="home-intro">
      <span className="eyebrow">ÞINGLÝSTIR KAUPSAMNINGAR · HMS</span>
      <h1>Hvað seljast heimilin á?</h1>
      <p className="intro">
        Raunverulegt kaupverð úr þinglýstum kaupsamningum, ekki ásett verð í
        auglýsingum.
      </p>
      <p className="micro map-hint">
        Veldu svæði á kortinu eða leitaðu að heimilisfangi til að sjá nýlegar
        sölur.
      </p>
      <ul className="start-links" aria-label="Fleiri leiðir">
        {(
          [
            [
              "/verdmat",
              Calculator,
              "Verðmeta eignina mína",
              "Verðbil út frá sambærilegum sölum",
            ],
            [
              "/kaupgeta",
              Wallet,
              "Hvað fæ ég fyrir peninginn?",
              "Hvar eignir hafa selst innan verðbils",
            ],
            ["/eign", History, "Sölusaga eignar", "Fyrri kaupsamningar íbúðar"],
          ] as const
        ).map(([href, Icon, label, note]) => (
          <li key={href}>
            <Link href={href}>
              <Icon size={18} aria-hidden />
              <span>
                <strong>{label}</strong>
                <small>{note}</small>
              </span>
              <ChevronRight size={16} aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
  const levelSelect = (
    <label className="field-label">
      Svæðaskipting
      <select
        value={mapLevel}
        onChange={(e) => {
          const level = e.target.value as typeof mapLevel;
          setMapLevel(level);
          setTab(level);
          setFilters((f) => ({
            ...f,
            district: "",
            postcode: "",
            municipality: level === "district" ? "0000" : "",
          }));
        }}
      >
        <option value="postcode">Póstsvæði</option>
        <option value="district">Borgarhlutar Reykjavíkur</option>
      </select>
    </label>
  );
  // Filters that differ from the defaults, counted on the mobile "Síur" button.
  const filterCount =
    activeFilters.length +
    (filters.municipality ? 1 : 0) +
    (filters.months !== initial.months ? 1 : 0);
  const controls = (
    <>
      {!dashboard && <div className="intro-in-controls">{homeIntro}</div>}
      <div className="control-title">
        <h2 id="filters-title">Síur</h2>
        <button
          className="icon-button drawer-close"
          onClick={() => setMobileFilters(false)}
          aria-label="Loka síum"
        >
          <X size={18} />
        </button>
        <SlidersHorizontal size={17} aria-hidden className="filters-icon" />
      </div>
      <span className="field-label">Tímabil</span>
      <div className="period-grid">
        {periods.map(([value, label]) => (
          <button
            aria-pressed={filters.months === value}
            key={value}
            className={filters.months === value ? "active" : ""}
            onClick={() => update("months", value)}
          >
            {label}
          </button>
        ))}
      </div>
      {filters.months === "custom" && (
        <div className="range">
          <label>
            Frá
            <input
              aria-label="Frá dagsetningu"
              type="date"
              value={filters.from}
              onChange={(e) => update("from", e.target.value)}
            />
          </label>
          <label>
            Til
            <input
              aria-label="Til dagsetningar"
              type="date"
              value={filters.to}
              onChange={(e) => update("to", e.target.value)}
            />
          </label>
        </div>
      )}
      <label className="field-label" htmlFor="type">
        Tegund eignar
      </label>
      <div className="segmented">
        {[
          ["all", "Allar íbúðir"],
          ["apartment", "Fjölbýli"],
          ["house", "Sérbýli"],
        ].map(([v, l]) => (
          <button
            key={v}
            id={v === "all" ? "type" : undefined}
            aria-pressed={filters.type === v}
            className={filters.type === v ? "active" : ""}
            onClick={() => update("type", v)}
          >
            {l}
          </button>
        ))}
      </div>
      <label className="field-label" htmlFor="municipality">
        Sveitarfélag
      </label>
      <select
        id="municipality"
        value={filters.municipality}
        onChange={(e) => update("municipality", e.target.value)}
      >
        <option value="">Öll sveitarfélög</option>
        {Object.entries(MUNICIPALITIES).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
      {!dashboard && (
        <>
          <label className="field-label" htmlFor="metric">
            Litur á korti sýnir
          </label>
          <select
            id="metric"
            value={metric}
            onChange={(e) => setMetric(e.target.value as Metric)}
          >
            {Object.entries(metricLabels).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </>
      )}
      {levelSelect}
      <button
        className="advanced-button"
        onClick={() => setAdvanced(!advanced)}
        aria-expanded={advanced}
      >
        <SlidersHorizontal size={15} /> Fleiri síur{" "}
        <span>{advanced ? "−" : "+"}</span>
      </button>
      {advanced && (
        <div className="advanced">
          <div className="range">
            {[
              ["minArea", "Frá m²"],
              ["maxArea", "Til m²"],
              ["minBuilt", "Byggt frá"],
              ["maxBuilt", "Byggt til"],
              ["minPrice", "Verð frá (m.kr.)"],
              ["maxPrice", "Verð til (m.kr.)"],
            ].map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  type="number"
                  min="0"
                  value={filters[key as keyof typeof initial]}
                  onChange={(e) =>
                    update(key as keyof typeof initial, e.target.value)
                  }
                />
              </label>
            ))}
          </div>
          {(filters.minPrice || filters.maxPrice) && (
            <p className="micro">
              Verðsía þrengir úrtakið: miðgildi innan verðbils lýsa ekki
              markaðnum í heild.
            </p>
          )}
          <label>
            Herbergi
            <select
              value={filters.rooms}
              onChange={(e) => update("rooms", e.target.value)}
            >
              <option value="">Öll</option>
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n === 5 ? "5+" : n}
                </option>
              ))}
            </select>
          </label>
          <label>
            Póstnúmer
            <input
              value={filters.postcode}
              maxLength={3}
              inputMode="numeric"
              onChange={(e) => update("postcode", e.target.value)}
            />
          </label>
        </div>
      )}
      <div className="divider" />
      {!dashboard && (
        <>
          <label className="switch-row">
            <span>
              <Layers size={17} /> Sýna einstakar sölur
            </span>
            <input
              type="checkbox"
              checked={points}
              onChange={(e) => setPoints(e.target.checked)}
            />
          </label>
          {points && (
            <p className="micro">
              Allt að 1.500 nýjustu staðsettu sölurnar. Þysjaðu inn til að sjá
              einstakar eignir. Punktar eru hnit staðfanga, ekki íbúða;
              appelsínugulur hringur merkir fleiri sölur á sama staðfangi, t.d.
              íbúðir í fjölbýlishúsi.
            </p>
          )}
        </>
      )}
      <div className="source-badge">
        <span className="live-dot" />
        Þinglýstir kaupsamningar
        <small>
          {data
            ? `Gögn uppfærð ${date(data.downloadedAt)}`
            : "Sæki gögn frá HMS…"}
        </small>
        {data && (
          <small>
            Nýjasti samningur: {date(data.latestSale)}
            <br />
            Nýjasta þinglýsing: {date(data.latestRegistration)}
          </small>
        )}
      </div>
      <Link href="/um-gognin" className="method-link">
        <Info size={13} /> Um gögnin og aðferðafræði
      </Link>
    </>
  );

  const incompleteNote = data?.incomplete.length ? (
    <p className="micro incomplete-note">
      Síðustu mánuðir ({data.incomplete.map((m) => m.month).join(", ")}) eru
      líklega ófullgerðir: samningum er þinglýst nokkru eftir undirritun og þeir
      bætast enn við. <Link href="/nyskrad">Um þinglýsingartíma →</Link>
    </p>
  ) : null;
  const summary = data && (
    <>
      <div className="summary-heading">
        <span className="eyebrow">
          {query ? "LEIT" : filters.district ? "BORGARHLUTI" : "MARKAÐSYFIRLIT"}
        </span>
        <span className="summary-actions">
          <SavedSearches
            view={view}
            page={dashboard ? "/markadur" : "/"}
            onOpen={applyView}
          />
          <SharePanel
            view={view}
            path={dashboard ? "/markadur" : "/"}
            title={selected}
            range={{ from: data.from, to: data.to }}
            version={data.version}
          />
          {(filters.district || filters.postcode) && (
            <button
              className="icon-button"
              onClick={() =>
                setFilters((f) => ({ ...f, district: "", postcode: "" }))
              }
              aria-label="Hreinsa svæðisval"
            >
              <X size={16} />
            </button>
          )}
        </span>
      </div>
      <h2>{selected}</h2>
      <p className="caption">
        {date(data.from)} – {date(data.to)}
      </p>
      {activeFilters.length > 0 && (
        <ul className="filter-chips" aria-label="Virkar síur">
          {activeFilters.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      )}
      <div className="hero-stat">
        <span>
          Miðgildi söluverðs á m² <MedianExplain />
        </span>
        <strong>{ppm(data.summary.ppm)}</strong>
        <small>
          <span className="live-dot" />
          {num(data.summary.count)} gildar sölur á tímabilinu
        </small>
      </div>
      {data.summary.count === 0 ? (
        <div className="notice empty-results" role="status">
          <strong>Engar sölur fundust</strong>
          <p>
            {query
              ? `Engin skráð sala passar við „${query}“ með þessum síum. Athugaðu stafsetningu eða prófaðu götuheiti, póstnúmer eða svæði.`
              : "Engar skráðar sölur passa við þessar síur á tímabilinu."}
          </p>
          <span className="empty-actions">
            {query && (
              <button className="text-button" onClick={() => setQ("")}>
                <X size={14} /> Hreinsa leit
              </button>
            )}
            {filters.months !== "0" && (
              <button
                className="text-button"
                onClick={() => update("months", "0")}
              >
                <RotateCcw size={14} /> Skoða öll tímabil
              </button>
            )}
          </span>
        </div>
      ) : (
        data.summary.sparse && (
          <p className="notice">
            {data.summary.count < 5 ? strings.suppressed : strings.sparse}
          </p>
        )
      )}
      <div className="stat-grid">
        <div>
          <span>Miðgildi kaupverðs</span>
          <strong>{money(data.summary.price)}</strong>
        </div>
        <div>
          <span>Breyting frá fyrra tímabili</span>
          <strong className="green">{percent(data.summary.change)}</strong>
        </div>
      </div>
      <p className="micro">
        Samanburður: {num(data.summary.previousCount)} sölur á jafn löngu fyrra
        tímabili. Breytt samsetning seldra eigna getur haft áhrif.{" "}
        <Link className="inline-link" href={compositionHref}>
          Skoða samsetningu →
        </Link>
      </p>
    </>
  );
  return (
    <main id="main" className={dashboard ? "dashboard" : "explorer"}>
      <div className="search-bar">
        <Search size={19} />
        <input
          aria-label={strings.search}
          placeholder={strings.search}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {q ? (
          <button
            className="icon-button"
            aria-label="Hreinsa leit"
            onClick={() => setQ("")}
          >
            <X size={16} />
          </button>
        ) : (
          <span className="search-hint">Heimilisfang / svæði</span>
        )}
      </div>
      <button
        className="mobile-filter-button"
        aria-expanded={mobileFilters}
        aria-controls="filters"
        onClick={() => setMobileFilters(!mobileFilters)}
      >
        <SlidersHorizontal size={17} aria-hidden /> Síur
        {filterCount > 0 && (
          <span className="filter-count">
            <span className="sr-only">, virkar: </span>
            {filterCount}
          </span>
        )}
      </button>
      {!dashboard && (
        <div className="map-wrapper">
          <SalesMap
            data={data}
            metric={metric}
            level={mapLevel}
            municipality={filters.municipality}
            selected={
              mapLevel === "postcode" ? filters.postcode : filters.district
            }
            onSelect={(id) => choose({ id, kind: mapLevel } as AreaStats)}
            showPoints={points || !!query}
            focusKey={query}
          />
          <div className="map-scope">
            <span className="live-dot" /> Höfuðborgarsvæðið <span> / </span>{" "}
            {mapLevel === "postcode" ? "Póstsvæði" : "Borgarhlutar Reykjavíkur"}
            <span className="scope-hint">
              {" "}
              · Smelltu á svæði til að sjá sölur
            </span>
          </div>
          <div className="map-legend">
            <strong>{metricLabels[metric]}</strong>
            <div className="legend-colors">
              {palette.map((c) => (
                <span key={c} style={{ background: c }} />
              ))}
            </div>
            <div className="legend-labels">
              <span>{metricFormat(cutoffs[0] ?? null, metric)}</span>
              <span>{metricFormat(cutoffs[3] ?? null, metric)}</span>
            </div>
            <small>Litir eftir fimmtungum · Grátt: ófullnægjandi gögn</small>
          </div>
        </div>
      )}
      <aside
        id="filters"
        aria-labelledby="filters-title"
        className={`controls panel ${mobileFilters ? "mobile-open" : ""}`}
        onKeyDown={(e) => {
          if (e.key === "Escape" && mobileFilters) {
            setMobileFilters(false);
            document
              .querySelector<HTMLElement>(".mobile-filter-button")
              ?.focus();
          }
        }}
      >
        {controls}
      </aside>
      {loading && (
        <div className="loading-pill" role="status">
          <span className="spinner" /> Uppfæri niðurstöður…
        </div>
      )}
      {error && (
        <div className="error-banner" role="alert">
          {error}
          <button onClick={() => setFilters({ ...filters })}>
            Reyna aftur
          </button>
        </div>
      )}
      {!dashboard ? (
        <aside
          className={`details panel ${loading ? "updating" : ""}`}
          aria-busy={loading}
        >
          {!filters.district && !filters.postcode && !query && (
            <div className="intro-in-details">{homeIntro}</div>
          )}
          {data ? (
            <>
              {summary}
              <div className="section-title">
                <h3>Verðþróun</h3>
                <span className="section-tools">
                  þ.kr./m² {trendExport("ppm")}
                </span>
              </div>
              <TrendChart data={data.trend} />
              <p className="micro">
                3 mánaða hlaupandi miðgildi. Færri en 5 sölur eru ekki sýndar.
              </p>
              {incompleteNote}
              <div className="section-title">
                <h3>
                  {filters.district || filters.postcode || query
                    ? "Nýlegir kaupsamningar"
                    : "Skoðaðu svæðin"}
                </h3>
                <span>
                  {filters.district || filters.postcode || query
                    ? `${Math.min(data.recent.length, recentShown)} nýjustu`
                    : "Veldu svæði"}
                </span>
              </div>
              {filters.district || filters.postcode || query ? (
                <>
                  {data.recent.slice(0, recentShown).map((s) => (
                    <SaleCard key={s.id} sale={s} />
                  ))}
                  {data.recent.length > recentShown && (
                    <button
                      className="text-button show-more"
                      onClick={() => setRecentShown(data.recent.length)}
                    >
                      Sýna fleiri sölur ({data.recent.length - recentShown} til
                      viðbótar)
                    </button>
                  )}
                  <div className="stat-grid typical">
                    <div>
                      <span>Dæmigerð stærð</span>
                      <strong>{sqm(data.summary.area)}</strong>
                    </div>
                    <div>
                      <span>Byggingarár · miðgildi</span>
                      <strong>{year(data.summary.built)}</strong>
                    </div>
                    <div>
                      <span>Herbergi · miðgildi</span>
                      <strong>{num(data.summary.rooms)}</strong>
                    </div>
                    <div>
                      <span>Kaupverð / fasteignamat</span>
                      <strong>
                        {data.summary.ratio === null
                          ? "—"
                          : numberIS(data.summary.ratio, 2) + "×"}
                      </strong>
                      <small>
                        {num(data.summary.ratioCount)} sölur með mati
                      </small>
                    </div>
                  </div>
                  <button
                    className="text-button"
                    onClick={() =>
                      setFilters((f) => ({ ...f, district: "", postcode: "" }))
                    }
                  >
                    <ArrowLeft size={14} /> Til baka í svæðayfirlit
                  </button>
                  {(filters.district || filters.postcode) && (
                    <Link
                      className="text-button"
                      href={profileHref(
                        filters.district
                          ? { kind: "district", id: filters.district }
                          : { kind: "postcode", id: filters.postcode },
                      )}
                    >
                      <ArrowUpRight size={14} /> Svæðasíða: íbúar, umsvif og
                      þróun
                    </Link>
                  )}
                  {(filters.district || filters.postcode) && (
                    <Link
                      className="text-button"
                      href={`/samanburdur?${serializeFilters(
                        {
                          ...filters,
                          municipality: "",
                          postcode: "",
                          district: "",
                        },
                        undefined,
                        new URLSearchParams({
                          a: filters.district
                            ? `district:${filters.district}`
                            : `postcode:${filters.postcode}`,
                          b: filters.district
                            ? "district:4. Laugardalur"
                            : filters.postcode === "200"
                              ? "postcode:107"
                              : "postcode:200",
                        }),
                      )}`}
                    >
                      <ArrowUpRight size={14} /> Bera saman við annað svæði
                    </Link>
                  )}
                  <Link
                    className="text-button"
                    href={`/markadur?${serializeView({ ...view, metric: "ppm", points: false })}#dreifing`}
                  >
                    <ArrowUpRight size={14} /> Dreifing verðs á svæðinu
                  </Link>
                </>
              ) : (
                <>
                  <div className="area-tabs">
                    {[
                      ["district", "Borgarhlutar"],
                      ["postcode", "Póstnúmer"],
                      ["municipality", "Sveitarfélög"],
                    ].map(([v, l]) => (
                      <button
                        key={v}
                        className={tab === v ? "active" : ""}
                        onClick={() => setTab(v as typeof tab)}
                      >
                        {l}
                      </button>
                    ))}
                  </div>
                  {areaList.length ? (
                    areaList.slice(0, allAreas ? undefined : AREAS).map((a) => (
                      <button
                        className="area-row"
                        key={a.id}
                        onClick={() => choose(a)}
                      >
                        <span>
                          <strong>
                            {districtName(a.name)}
                            {a.place && (
                              <span className="place"> {a.place}</span>
                            )}
                          </strong>
                          <small>
                            {num(a.count)} sölur
                            {a.sparse ? " · fáar sölur" : ""}
                          </small>
                        </span>
                        <span>
                          {metricFormat(a[metric], metric)}{" "}
                          <ChevronRight size={14} />
                        </span>
                      </button>
                    ))
                  ) : (
                    <p className="notice">
                      Engin svæði með þessum síum. Prófaðu víðara tímabil.
                    </p>
                  )}
                  {areaList.length > AREAS && (
                    <button
                      className="text-button show-more"
                      aria-expanded={allAreas}
                      onClick={() => setAllAreas(!allAreas)}
                    >
                      {allAreas
                        ? "Sýna færri svæði"
                        : `Sýna öll ${num(areaList.length)} svæðin`}
                    </button>
                  )}
                </>
              )}
              <p className="coverage">
                <Check size={13} />
                {num(data.matchedCount)} af {num(data.total)} sölum tengdar
                opinberum hnitum.
              </p>
              <Link href="/verdmat" className="estimate-link">
                <span>
                  Hvað gæti eignin þín
                  <br />
                  <strong>verið verðmæt?</strong>
                </span>
                <ArrowUpRight size={22} />
              </Link>
            </>
          ) : !loading ? (
            filters.months === "custom" ? (
              <div className="empty">
                <Info />
                <h2>Veldu tímabil</h2>
                <p>
                  Veldu bæði upphafs- og lokadagsetningu í síunum, eða veldu
                  tilbúið tímabil.
                </p>
                <button
                  className="text-button"
                  onClick={() => update("months", initial.months)}
                >
                  <RotateCcw size={14} /> Nota síðustu 12 mánuði
                </button>
              </div>
            ) : (
              <div className="empty">
                <Info />
                <h2>Ekki tókst að sækja gögn</h2>
                <p>
                  Engar tölur eru sýndar fyrr en gögnin hafa borist. Þetta er
                  oftast tímabundið.
                </p>
                <button
                  className="text-button"
                  onClick={() => setFilters({ ...filters })}
                >
                  <RotateCcw size={14} /> Reyna aftur
                </button>
              </div>
            )
          ) : (
            <div className="skeleton skeleton-panel" />
          )}
        </aside>
      ) : (
        <section
          className={`market-content ${loading ? "updating" : ""}`}
          aria-busy={loading}
        >
          <span className="eyebrow">ÞINGLÝST KAUPVERÐ · HÖFUÐBORGARSVÆÐIÐ</span>
          <h1>Markaðurinn, í samhengi.</h1>
          <p className="intro">
            Sjáðu hvað hefur selst og hvernig markaðurinn þróast.
          </p>
          {data && (
            <>
              <div className="market-summary panel">{summary}</div>
              <span id="dreifing" />
              <PriceDistribution
                filters={filters}
                q={query}
                metric={dist}
                value={value}
                onChange={changeDistribution}
              />
              <div className="market-charts">
                {[
                  ["ppm", "Söluverð á fermetra"],
                  ["volume", "Fjöldi kaupsamninga"],
                  ["area", "Stærð seldra íbúða"],
                ].map(([kind, title]) => (
                  <article className="panel" key={kind}>
                    <div className="chart-head">
                      <h3>{title}</h3>
                      {trendExport(kind as TrendKind)}
                    </div>
                    <p className="caption">
                      {kind === "volume"
                        ? "Sölur í hverjum mánuði"
                        : "3 mánaða hlaupandi miðgildi"}
                    </p>
                    <TrendChart
                      data={data.trend}
                      kind={kind as "ppm" | "volume" | "area"}
                    />
                    {kind === "volume" && incompleteNote}
                  </article>
                ))}
              </div>
              <div className="market-tables">
                {[
                  ["Sveitarfélög", data.municipalities],
                  ["Póstnúmer", data.postcodes],
                ].map(([title, areas]) => (
                  <article className="panel" key={String(title)}>
                    <div className="chart-head">
                      <h3>{String(title)}</h3>
                      {exportContext && (
                        <ExportMenu
                          name={(ext) =>
                            fileName(
                              exportContext,
                              title === "Sveitarfélög"
                                ? "sveitarfelog"
                                : "postnumer",
                              ext,
                            )
                          }
                          csv={() =>
                            areasCsv(
                              areas as AreaStats[],
                              exportContext,
                              `Samanburður svæða: ${title}`,
                            )
                          }
                        />
                      )}
                    </div>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Svæði</th>
                            <th>kr./m²</th>
                            <th>Sölur</th>
                            <th>Breyting</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(areas as AreaStats[]).map((a) => (
                            <tr key={a.id}>
                              <td>
                                {a.name}
                                {a.place && ` ${a.place}`}
                              </td>
                              <td>{ppm(a.ppm)}</td>
                              <td>
                                {num(a.count)}
                                {a.sparse ? " *" : ""}
                              </td>
                              <td>{percent(a.change)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </article>
                ))}
              </div>
              <article className="panel">
                <div className="chart-head">
                  <h3>Mánaðarleg gögn og úrtaksstærð</h3>
                  {exportContext && (
                    <ExportMenu
                      name={(ext) =>
                        fileName(exportContext, "manadarlegt", ext)
                      }
                      csv={() => trendCsv(data.trend, exportContext)}
                    />
                  )}
                </div>
                <p className="caption">
                  Verð og stærð byggja á þriggja mánaða glugga sem lýkur í
                  viðkomandi mánuði. † líklega ófullgerður mánuður.
                </p>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Mánuður</th>
                        <th>Miðgildi / m²</th>
                        <th>Stærð</th>
                        <th>Sölur í glugga</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.trend
                        .slice()
                        .reverse()
                        .slice(0, allMonths ? undefined : 12)
                        .map((t) => (
                          <tr key={t.month}>
                            <td>
                              {t.month}
                              {data.incomplete.some(
                                (m) => m.month === t.month,
                              ) && " †"}
                            </td>
                            <td>{ppm(t.ppm)}</td>
                            <td>{sqm(t.area)}</td>
                            <td>{num(t.count)}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
                {data.trend.length > 12 && (
                  <button
                    className="text-button"
                    aria-expanded={allMonths}
                    onClick={() => setAllMonths(!allMonths)}
                  >
                    {allMonths
                      ? "Sýna aðeins síðustu 12 mánuði"
                      : `Sýna alla ${num(data.trend.length)} mánuðina`}
                  </button>
                )}
              </article>
              <PeriodDevelopment
                quarters={data.quarters ?? []}
                years={data.years ?? []}
                cpiMonth={data.cpiMonth ?? null}
              />
            </>
          )}
          {extra}
        </section>
      )}
    </main>
  );
}
