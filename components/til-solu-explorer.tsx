"use client";
// "Fasteignir til sölu": map-first explorer of advertised listings with
// monitoring areas (Eignavakt). Listings are loaded once and filtered in the
// browser, so filters and the viewport list react immediately.
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BellRing,
  Circle,
  Hexagon,
  Info,
  List,
  Map as MapIcon,
  PanelRight,
  SlidersHorizontal,
  X,
} from "lucide-react";
import type { ArchivedListing, ListingsResponse, PublicListing } from "@/lib/listing-api";
import { ListingArchive, archiveSearch } from "./listing-archive";
import {
  EMPTY_FILTERS,
  activeFilterCount,
  historyFilters,
  matchesFilters,
  normalizeWatchFilters,
  requiredFields,
  type ListingFilters,
} from "@/lib/listing-filter";
import type { ListingType } from "@/lib/listing-types";
import { COMPONENT, type Component } from "@/lib/listing-renovations";
import historyStyles from "./listing-history.module.css";
import { inBbox, type AreaGeometry, type Bbox } from "@/lib/geo";
import {
  AREA_COLORS,
  MAX_AREAS,
  areaMatches,
  newAreaId,
  type WatchArea,
} from "@/lib/watch";
import {
  loadDrafts,
  loadLink,
  saveDrafts,
  saveLink,
  type DeviceLink,
} from "@/lib/watch-drafts";
import {
  ListingCard,
  ListingDetail,
  ListingPreview,
  dateTime,
} from "./listing-card";
import { SaveDialog, WatchPanel, type SyncState } from "./watch-panel";
import type { MapApi } from "./til-solu-map";

const TilSoluMap = dynamic(() => import("./til-solu-map"), {
  ssr: false,
  loading: () => <div className="map-loading">Hleð korti…</div>,
});

type View = "both" | "map" | "list";
type Sort = "new" | "priceAsc" | "priceDesc" | "size";
const FILTERS_KEY = "fasteign.listingFilters";
const HINT_KEY = "fasteign.watchHintSeen";
const LIST_STEP = 60;
const PRICES = [20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 150, 200, 300];
const SIZES = [30, 50, 70, 90, 100, 110, 130, 160, 200, 250, 300];
const TYPES: [ListingType, string][] = [
  ["apartment", "Fjölbýli"],
  ["house", "Einbýli"],
  ["terraced", "Rað-/parhús"],
  ["other", "Annað"],
];

function loadFilters(): ListingFilters {
  try {
    const raw = JSON.parse(localStorage.getItem(FILTERS_KEY) ?? "null");
    if (!raw) return EMPTY_FILTERS;
    return {
      ...EMPTY_FILTERS,
      ...normalizeWatchFilters(raw),
      ...historyFilters(raw),
      municipality:
        typeof raw.municipality === "string"
          ? raw.municipality.slice(0, 60)
          : "",
      postcode: typeof raw.postcode === "string" && /^\d{3}(?:,\d{3}){0,19}$/.test(raw.postcode) ? raw.postcode : "",
      newDays: [3, 7, 30].includes(raw.newDays) ? raw.newDays : 0,
      openHouse: raw.openHouse === true,
    };
  } catch {
    return EMPTY_FILTERS;
  }
}

function Select({
  label,
  value,
  onChange,
  options,
  id,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: [string, string][];
  id: string;
}) {
  return (
    <label className="ls-select" htmlFor={id}>
      <span>{label}</span>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

export function TilSoluExplorer({ initialKey }: { initialKey: string | null }) {
  const [data, setData] = useState<ListingsResponse | null>(null),
    [loadError, setLoadError] = useState(""),
    [filters, setFiltersState] = useState<ListingFilters>(EMPTY_FILTERS),
    [moreFilters, setMoreFilters] = useState(false),
    [view, setView] = useState<View>("both"),
    [tab, setTab] = useState<"listings" | "watch">("listings"),
    [bounds, setBounds] = useState<Bbox | null>(null),
    [selected, setSelected] = useState<string | null>(null),
    [group, setGroup] = useState<string[]>([]),
    [hovered, setHovered] = useState<string | null>(null),
    [detail, setDetail] = useState<string | null>(null),
    [archived, setArchived] = useState<ArchivedListing | null>(null),
    [sort, setSort] = useState<Sort>("new"),
    [shown, setShown] = useState(LIST_STEP),
    [areas, setAreas] = useState<WatchArea[]>([]),
    [activeArea, setActiveArea] = useState<string | null>(null),
    [drawMode, setDrawMode] = useState<"circle" | "polygon" | null>(null),
    [vertices, setVertices] = useState(0),
    [message, setMessage] = useState<{
      text: string;
      undo?: () => void;
    } | null>(null),
    [link, setLink] = useState<DeviceLink | null>(null),
    [sync, setSync] = useState<SyncState>("draft"),
    [saveOpen, setSaveOpen] = useState(false),
    [filtersOpen, setFiltersOpen] = useState(false),
    [sheetOpen, setSheetOpen] = useState(false),
    [mobile, setMobile] = useState(false),
    [now, setNow] = useState(0),
    // First-visit pointer to monitoring areas; dismissed for good once closed.
    [hint, setHint] = useState(false),
    api = useRef<MapApi | null>(null),
    saveTimer = useRef(0),
    initialDone = useRef(false),
    topbar = useRef<HTMLDivElement>(null),
    // Bottom edge of the floating top bar; panels and banners sit below it.
    [top, setTop] = useState(104);

  // --- Loading --------------------------------------------------------------
  const load = useCallback(() => {
    setLoadError("");
    fetch("/api/til-solu")
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d: ListingsResponse) => {
        setData(d);
        setNow(Date.now());
      })
      .catch(() => setLoadError("Ekki tókst að sækja auglýsingar."));
  }, []);
  // Refresh every five minutes so a page left open does not show old inventory
  // or miss a freshness warning.
  useEffect(() => {
    const timer = window.setInterval(load, 5 * 60_000);
    return () => window.clearInterval(timer);
  }, [load]);
  useEffect(() => {
    load();
    setFiltersState(loadFilters());
    try {
      setHint(!localStorage.getItem(HINT_KEY));
    } catch {}
    setNow(Date.now());
    const narrow = matchMedia("(max-width: 900px)"),
      update = () => setMobile(narrow.matches);
    update();
    narrow.addEventListener("change", update);
    // Areas: from the verified Eignavakt on this device, otherwise drafts.
    const l = loadLink();
    if (!l) setAreas(loadDrafts());
    else {
      setLink(l);
      setSync("saving");
      fetch("/api/eignavakt/manage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "get", token: l.token }),
      })
        .then(async (r) => {
          const body = await r.json().catch(() => ({}));
          if (r.ok) {
            setAreas(body.view.areas);
            setSync("synced");
          } else if (r.status === 404) {
            // The link was revoked (a newer one was issued) or unsubscribed.
            saveLink(null);
            setLink(null);
            setSync("draft");
            setAreas(loadDrafts());
          } else setSync("error");
        })
        .catch(() => setSync("error"));
    }
    return () => narrow.removeEventListener("change", update);
  }, [load]);

  const setFilters = (patch: Partial<ListingFilters>) => {
    setFiltersState((f) => {
      const next = { ...f, ...patch };
      try {
        localStorage.setItem(FILTERS_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
    setShown(LIST_STEP);
  };

  useEffect(() => {
    const el = topbar.current;
    if (!el) return;
    const observer = new ResizeObserver(() =>
      setTop(Math.round(el.offsetTop + el.offsetHeight + 10)),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // --- Derived data ---------------------------------------------------------
  const listings = useMemo(() => data?.listings ?? [], [data]),
    byKey = useMemo(() => new Map(listings.map((l) => [l.key, l])), [listings]),
    sources = useMemo(
      () => new Map((data?.sources ?? []).map((s) => [s.id, s])),
      [data],
    ),
    sourceName = (l: PublicListing) =>
      sources.get(l.provider)?.name ?? l.provider,
    filtered = useMemo(
      () =>
        listings.filter((l) => matchesFilters(l, filters, now || Date.now())),
      [listings, filters, now],
    ),
    mapVisible = view !== "list",
    inView = useMemo(() => {
      const list =
        mapVisible && bounds
          ? filtered.filter(
              (l) => l.location && inBbox(l.location.coordinates, bounds),
            )
          : filtered;
      const s = [...list];
      if (sort === "priceAsc")
        s.sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
      else if (sort === "priceDesc")
        s.sort((a, b) => (b.price ?? -1) - (a.price ?? -1));
      else if (sort === "size")
        s.sort((a, b) => (b.size ?? -1) - (a.size ?? -1));
      return s;
    }, [filtered, bounds, mapVisible, sort]),
    unlocated = filtered.filter((l) => !l.location).length,
    counts = useMemo(
      () =>
        Object.fromEntries(
          areas.map((a) => [
            a.id,
            listings.filter(
              (l) =>
                l.status === "active" && areaMatches(l, a, now || Date.now()),
            ).length,
          ]),
        ),
      [areas, listings, now],
    ),
    municipalities = useMemo(
      () =>
        [
          ...new Set(
            listings
              .map((l) => l.address.municipality)
              .filter(Boolean) as string[],
          ),
        ].sort((a, b) => a.localeCompare(b, "is")),
      [listings],
    ),
    postcodes = useMemo(
      () =>
        [
          ...new Set(
            listings.map((l) => l.address.postcode).filter(Boolean) as string[],
          ),
        ].sort(),
      [listings],
    ),
    nFilters = activeFilterCount(filters),
    needs = requiredFields(filters),
    syncedAt =
      data?.sources
        .map((s) => s.lastSuccess)
        .filter(Boolean)
        .sort()
        .at(-1) ?? null,
    staleSources = data?.sources.filter((s) => s.freshness !== "fresh") ?? [];

  // Open a listing from ?eign= once data is in.
  useEffect(() => {
    if (!data || initialDone.current || !initialKey) return;
    initialDone.current = true;
    const l = byKey.get(initialKey);
    if (!l) {
      archiveSearch({eign:initialKey}).then(({items})=>{
        if (items.length) showArchived(items[0]);
        else setMessage({text:"Auglýsingin fannst ekki í tiltækum gögnum."});
      }).catch(()=>setMessage({text:"Ekki tókst að sækja auglýsingasögu."}));
      return;
    }
    setSelected(l.key);
    setDetail(l.key);
    setTab("listings");
    if (window.innerWidth <= 900) setSheetOpen(true);
    if (l.location)
      setTimeout(() => api.current?.focus(l.location!.coordinates), 400);
  }, [data, byKey, initialKey]);

  // Keep the selected row visible in the list.
  useEffect(() => {
    if (!selected) return;
    document
      .querySelector(`.ls-card[data-key="${CSS.escape(selected)}"]`)
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selected]);

  // --- Areas ----------------------------------------------------------------
  const persist = useCallback(
    (next: WatchArea[]) => {
      if (!link) {
        saveDrafts(next);
        return;
      }
      setSync("saving");
      window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(async () => {
        try {
          const r = await fetch("/api/eignavakt/manage", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "update",
              token: link.token,
              areas: next,
            }),
          });
          const body = await r.json().catch(() => ({}));
          if (!r.ok) throw Error(body.error);
          // Take the server's monitoring start times without discarding edits
          // made while the request was in flight.
          const server = new Map(
            (body.view.areas as WatchArea[]).map((a) => [a.id, a.activeSince]),
          );
          setAreas((current) =>
            current.map((a) =>
              server.has(a.id) ? { ...a, activeSince: server.get(a.id)! } : a,
            ),
          );
          setSync("synced");
        } catch (e) {
          setSync("error");
          setMessage({
            text: (e as Error).message || "Breytingar vistuðust ekki.",
          });
        }
      }, 700);
    },
    [link],
  );
  const updateAreas = (next: WatchArea[]) => {
    setAreas(next);
    persist(next);
  };
  const changeArea = (a: WatchArea) =>
    updateAreas(
      areas.map((x) =>
        x.id === a.id ? { ...a, updated: new Date().toISOString() } : x,
      ),
    );
  const setGeometry = (id: string, geometry: AreaGeometry) => {
    const a = areas.find((x) => x.id === id);
    if (a) changeArea({ ...a, geometry });
  };
  function addArea(geometry: AreaGeometry) {
    setDrawMode(null);
    if (areas.length >= MAX_AREAS) {
      setMessage({ text: `Mest ${MAX_AREAS} vaktarsvæði.` });
      return;
    }
    const used = new Set(areas.map((a) => a.color)),
      t = new Date().toISOString(),
      n = areas.length + 1,
      area: WatchArea = {
        id: newAreaId(),
        name: `Vaktarsvæði ${n}`,
        color:
          AREA_COLORS.find((c) => !used.has(c)) ??
          AREA_COLORS[n % AREA_COLORS.length],
        enabled: true,
        geometry,
        filters: normalizeWatchFilters(filters),
        created: t,
        updated: t,
        activeSince: null,
      };
    updateAreas([...areas, area]);
    setActiveArea(area.id);
    setTab("watch");
    if (view === "map") setView("both");
    if (mobile) setSheetOpen(true);
  }
  function deleteArea(id: string) {
    const before = areas,
      gone = areas.find((a) => a.id === id);
    updateAreas(areas.filter((a) => a.id !== id));
    setActiveArea(null);
    setMessage({
      text: `${gone?.name ?? "Svæði"} eytt.`,
      undo: () => {
        updateAreas(before);
        setMessage(null);
      },
    });
  }
  function startDraw(mode: "circle" | "polygon") {
    setActiveArea(null);
    setSelected(null);
    setDrawMode(mode);
    setVertices(0);
    if (mobile) setSheetOpen(false);
  }

  // Keyboard: Escape cancels drawing, Enter finishes and Backspace undoes a
  // polygon vertex (outside text fields).
  useEffect(() => {
    if (!drawMode) return;
    const key = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest?.(
        "input, select, textarea",
      );
      if (e.key === "Escape") setDrawMode(null);
      else if (drawMode === "polygon" && !typing && e.key === "Enter")
        api.current?.finishPolygon();
      else if (drawMode === "polygon" && !typing && e.key === "Backspace") {
        e.preventDefault();
        api.current?.undoVertex();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [drawMode]);

  useEffect(() => {
    if (!message || message.undo) return;
    const t = setTimeout(() => setMessage(null), 6000);
    return () => clearTimeout(t);
  }, [message]);

  // --- Selection ------------------------------------------------------------
  function select(key: string | null, keys?: string[]) {
    setSelected(key);
    setGroup(key ? (keys?.length ? keys : [key]) : []);
    if (key) {
      setDetail(null);
      setTab("listings");
    }
  }
  function openDetail(key: string) {
    setSelected(key);
    setDetail(key);
    setTab("listings");
    if (view === "map") setView("both");
    if (mobile) setSheetOpen(true);
  }
  function showArchived(item: ArchivedListing) {
    setArchived(item);
    setSelected(null);
    setGroup([]);
    setDetail(item.listing.key);
    setTab("listings");
    if (window.innerWidth <= 900) setSheetOpen(true);
  }
  const cover = mobile
    ? { right: 0, left: 0, top, bottom: view === "both" ? 92 : 0 }
    : { right: view === "both" ? 432 : 0, left: 72, top, bottom: 0 };

  const previewListings = group
    .map((k) => byKey.get(k))
    .filter(Boolean) as PublicListing[];
  const archiveItem = archived && archived.listing.key === detail ? archived : null;
  const detailListing = detail ? byKey.get(detail) ?? archiveItem?.listing : undefined;

  // --- Rendering ------------------------------------------------------------
  const chosenCodes = filters.postcode.split(",").filter(Boolean);
  const filterControls = (
    <div className="ls-filters" role="group" aria-label="Síur">
      <Select
        id="f-type"
        label="Tegund"
        value={filters.types.length === 1 ? filters.types[0] : ""}
        onChange={(v) => setFilters({ types: v ? [v as ListingType] : [] })}
        options={[["", "Allar"], ...TYPES]}
      />
      <Select
        id="f-minprice"
        label="Verð frá"
        value={filters.minPrice === null ? "" : String(filters.minPrice / 1e6)}
        onChange={(v) => setFilters({ minPrice: v ? Number(v) * 1e6 : null })}
        options={[
          ["", "Ekkert lágmark"],
          ...PRICES.map((p) => [String(p), `${p} m.kr.`] as [string, string]),
        ]}
      />
      <Select
        id="f-maxprice"
        label="Verð til"
        value={filters.maxPrice === null ? "" : String(filters.maxPrice / 1e6)}
        onChange={(v) => setFilters({ maxPrice: v ? Number(v) * 1e6 : null })}
        options={[
          ["", "Ekkert hámark"],
          ...PRICES.map((p) => [String(p), `${p} m.kr.`] as [string, string]),
        ]}
      />
      <Select
        id="f-minsize"
        label="Stærð frá"
        value={filters.minSize === null ? "" : String(filters.minSize)}
        onChange={(v) => setFilters({ minSize: v ? Number(v) : null })}
        options={[
          ["", "Allar"],
          ...SIZES.map((s) => [String(s), `${s} m²`] as [string, string]),
        ]}
      />
      <Select
        id="f-maxsize"
        label="Stærð til"
        value={filters.maxSize === null ? "" : String(filters.maxSize)}
        onChange={(v) => setFilters({ maxSize: v ? Number(v) : null })}
        options={[
          ["", "Allar"],
          ...SIZES.map((s) => [String(s), `${s} m²`] as [string, string]),
        ]}
      />
      <Select
        id="f-rooms"
        label="Herbergi"
        value={filters.minRooms === null ? "" : String(filters.minRooms)}
        onChange={(v) => setFilters({ minRooms: v ? Number(v) : null })}
        options={[
          ["", "Öll"],
          ...[1, 2, 3, 4, 5].map(
            (n) => [String(n), `${n}+`] as [string, string],
          ),
        ]}
      />
      <button
        className="ls-more-button"
        aria-expanded={moreFilters}
        aria-controls="ls-more-filters"
        onClick={() => setMoreFilters(!moreFilters)}
      >
        Fleiri síur
      </button>
      {moreFilters && (
        <div id="ls-more-filters" className={`ls-filters-more ${historyStyles.options}`}>
          <Select
            id="f-bed"
            label="Svefnherbergi"
            value={
              filters.minBedrooms === null ? "" : String(filters.minBedrooms)
            }
            onChange={(v) => setFilters({ minBedrooms: v ? Number(v) : null })}
            options={[
              ["", "Öll"],
              ...[1, 2, 3, 4].map(
                (n) => [String(n), `${n}+`] as [string, string],
              ),
            ]}
          />
          <Select
            id="f-muni"
            label="Sveitarfélag"
            value={filters.municipality}
            onChange={(v) => setFilters({ municipality: v })}
            options={[
              ["", "Öll"],
              ...municipalities.map((m) => [m, m] as [string, string]),
            ]}
          />
          <Select
            id="f-postcode"
            label="Póstnúmer"
            value=""
            onChange={(v) => { if (v) setFilters({ postcode: [...chosenCodes,v].join(",") }); }}
            options={[
              ["", chosenCodes.length ? chosenCodes.length >= 20 ? "Hámarki náð" : "Bæta við" : "Öll"],
              ...postcodes.filter(p => chosenCodes.length < 20 && !chosenCodes.includes(p)).map((p) => [p, p] as [string, string]),
            ]}
          />
          <Select
            id="f-new"
            label="Fyrst séð"
            value={String(filters.newDays)}
            onChange={(v) => setFilters({ newDays: Number(v) })}
            options={[
              ["0", "Hvenær sem er"],
              ["3", "Síðustu 3 daga"],
              ["7", "Síðustu 7 daga"],
              ["30", "Síðustu 30 daga"],
            ]}
          />
          <Select id="f-days" label="Dagar í sölu"
            value={String(filters.minDays)} onChange={(v) => setFilters({minDays:Number(v)})}
            options={[["0","Allir"], ["30","30+"], ["60","60+"], ["90","90+"], ["180","180+"]]} />
          <Select id="f-cuts" label="Verðlækkanir"
            value={String(filters.minReductions)} onChange={(v) => setFilters({minReductions:Number(v)})}
            options={[["0","Allar"], ["1","1+"], ["2","2+"], ["3","3+"]]} />
          <Select id="f-projects" label="Endurnýjun" value=""
            onChange={(v) => {
              if (!v) return;
              if (v === "unknown") setFilters(historyFilters({...filters, noHistory:true}));
              else setFilters({projects:[...filters.projects, v as Component], noHistory:false});
            }}
            options={[
              ["", filters.projects.length || filters.noHistory ? "Velja verk" : "Allar eignir"],
              ["unknown", "Saga óþekkt"],
              ...Object.entries(COMPONENT).filter(([k]) => !filters.projects.includes(k as Component) && !["cracks", "rendering"].includes(k)).map(([k,label]) => [k,label] as [string,string])
            ]} />
          {filters.projects.length > 0 && <>
            <Select id="f-period" label="Síðustu ár"
              value={String(filters.withinYears)} onChange={(v) => setFilters({withinYears:Number(v)})}
              options={[["0","Hvenær sem er"],["5","5 ár"],["10","10 ár"],["15","15 ár"],["20","20 ár"]]} />
            <label className="watch-check">
              <input type="checkbox" checked={filters.fullOnly} onChange={(e) => setFilters({fullOnly:e.target.checked})} />
              Aðeins að fullu
            </label>
            <label className="watch-check">
              <input type="checkbox" checked={filters.verifiedOnly} onChange={(e) => setFilters({verifiedOnly:e.target.checked})} />
              Aðeins yfirfarið
            </label>
          </>}
          <label className="watch-check ls-open-house">
            <input
              type="checkbox"
              checked={filters.openHouse}
              onChange={(e) => setFilters({ openHouse: e.target.checked })}
            />
            Opið hús framundan
          </label>
          {(chosenCodes.length > 0 || filters.projects.length > 0 || filters.noHistory) && <div className={historyStyles.chips}>
            {chosenCodes.map(code => <button key={code} aria-label={`Fjarlægja póstnúmer ${code}`} onClick={() => setFilters({postcode: chosenCodes.filter(p=>p!==code).join(",")})}>{code} ×</button>)}
            {filters.noHistory && <button onClick={() => setFilters({noHistory:false})}>Óþekkt framkvæmdasaga ×</button>}
            {filters.projects.map(k => <button key={k} aria-label={`Fjarlægja síu, ${COMPONENT[k]}`} onClick={() => setFilters(historyFilters({...filters, projects:filters.projects.filter(p=>p!==k)}))}>{COMPONENT[k]} ×</button>)}
            {filters.projects.length > 0 && <span className="micro">Öll valin verk þurfa að vera skráð sem lokið. Sjálfvirk greining getur verið röng.</span>}
            {filters.noHistory && <span className="micro">Engar upplýsingar fundust. Framkvæmdir gætu hafa átt sér stað.</span>}
          </div>}
        </div>
      )}
    </div>
  );

  const statusLine = data && data.state !== "none" && (
    <p className="ls-sync micro">
      <span className={`live-dot${data.state === "stale" ? " stale" : ""}`} />
      <span>
        Heimild: {data.sources.map((s) => s.attribution).join(", ")} · samstillt{" "}
        {dateTime(syncedAt)}
      </span>
    </p>
  );

  const dismissHint = () => {
    setHint(false);
    try {
      localStorage.setItem(HINT_KEY, "1");
    } catch {}
  };
  const hintCard = hint && areas.length === 0 && !detailListing && (
    <div className="ls-hint">
      <BellRing size={18} aria-hidden />
      <p>
        <strong>Fáðu póst þegar ný eign birtist.</strong> Teiknaðu hring utan um
        hverfi, veldu síur og vistaðu eignavakt.
      </p>
      <div className="ls-hint-actions">
        <button
          className="text-button"
          onClick={() => {
            dismissHint();
            setTab("watch");
          }}
        >
          Sýna hvernig
        </button>
        <button
          className="icon-button"
          onClick={dismissHint}
          aria-label="Loka ábendingu"
        >
          <X size={16} />
        </button>
      </div>
    </div>
  );

  const listContent = detailListing ? (
    <ListingDetail
      l={detailListing}
      now={now}
      sourceName={archiveItem?.sourceName ?? sourceName(detailListing)}
      syncedAt={archiveItem?.syncedAt ?? sources.get(detailListing.provider)?.lastSuccess ?? null}
      sale={archiveItem?.sale}
      onBack={() => {setDetail(null);setArchived(null)}}
      onShowOnMap={
        !archiveItem && detailListing.location && mapVisible
          ? () => {
              api.current?.focus(detailListing.location!.coordinates);
              if (mobile) setSheetOpen(false);
            }
          : null
      }
    />
  ) : (
    <>
      <div className="ls-list-head">
        <p className="ls-count" role="status" aria-live="polite">
          <strong>{inView.length}</strong>{" "}
          {mapVisible && bounds ? "eignir á kortasvæðinu" : "eignir"}
          {nFilters > 0 && ` · ${filtered.length} passa við síur`}
        </p>
        <Select
          id="ls-sort"
          label="Röðun"
          value={sort}
          onChange={(v) => setSort(v as Sort)}
          options={[
            ["new", "Nýjast"],
            ["priceAsc", "Lægst verð"],
            ["priceDesc", "Hæst verð"],
            ["size", "Stærst"],
          ]}
        />
      </div>
      {!!data?.sources.length && <ListingArchive onOpen={showArchived} />}
      {needs.length > 0 && (
        <p className="micro">
          Eignir án upplýsinga um {needs.join(", ")} eru faldar meðan sían er
          virk.
        </p>
      )}
      {!!data?.inventory?.duplicateAds && (
        <p className="micro">Í heild eru {data.inventory.advertised} auglýsingar. Þar af virðast {data.inventory.duplicateAds} vera tvíteknar. Auðkenni vantar fyrir {data.inventory.unresolved}.</p>
      )}
      {mapVisible && unlocated > 0 && (
        <p className="micro">
          {unlocated} {unlocated === 1 ? "eign" : "eignir"} án staðsetningar{" "}
          {unlocated === 1 ? "sést" : "sjást"} aðeins í „Aðeins listi“.
        </p>
      )}
      {inView.length === 0 ? (
        <div className="ls-empty">
          {data?.state === "none" ? (
            <p>Engar auglýsingar eru tengdar enn.</p>
          ) : (
            <>
              <p>
                Engar eignir {mapVisible ? "á þessu kortasvæði" : ""} passa við
                síurnar.
              </p>
              {nFilters > 0 && (
                <button
                  className="text-button"
                  onClick={() => setFilters(EMPTY_FILTERS)}
                >
                  Hreinsa síur
                </button>
              )}
            </>
          )}
        </div>
      ) : (
        <ul className="ls-list">
          {inView.slice(0, shown).map((l) => (
            <ListingCard
              key={l.key}
              l={l}
              now={now}
              active={selected === l.key}
              sourceName={sourceName(l)}
              onSelect={() => {
                select(l.key);
                if (l.location) api.current?.focus(l.location.coordinates);
                if (mobile) setSheetOpen(false);
              }}
              onHover={(on) => setHovered(on ? l.key : null)}
              onDetails={() => openDetail(l.key)}
            />
          ))}
        </ul>
      )}
      {inView.length > shown && (
        <button
          className="secondary-button ls-show-more"
          onClick={() => setShown(shown + LIST_STEP)}
        >
          Sýna fleiri ({inView.length - shown} eftir)
        </button>
      )}
    </>
  );

  const panel = (
    <>
      <div
        className="ls-tabs"
        role="tablist"
        aria-label="Efni hliðarspjalds"
        onKeyDown={(e) => {
          // Arrow keys move between the two tabs (WAI-ARIA tabs pattern).
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          const next = tab === "listings" ? "watch" : "listings";
          setTab(next);
          document.getElementById(`tab-${next}`)?.focus();
        }}
      >
        <button
          role="tab"
          id="tab-listings"
          aria-selected={tab === "listings"}
          aria-controls="ls-tabpanel"
          tabIndex={tab === "listings" ? 0 : -1}
          onClick={() => setTab("listings")}
        >
          Eignir <span className="ls-tab-count">{filtered.length}</span>
        </button>
        <button
          role="tab"
          id="tab-watch"
          aria-selected={tab === "watch"}
          aria-controls="ls-tabpanel"
          tabIndex={tab === "watch" ? 0 : -1}
          onClick={() => setTab("watch")}
        >
          Mín vaktarsvæði <span className="ls-tab-count">{areas.length}</span>
        </button>
      </div>
      <div
        className="ls-panel-body"
        role="tabpanel"
        id="ls-tabpanel"
        aria-labelledby={tab === "listings" ? "tab-listings" : "tab-watch"}
      >
        {tab === "listings" ? (
          <>
            {hintCard}
            {statusLine}
            {listContent}
          </>
        ) : (
          <WatchPanel
            areas={areas}
            activeArea={activeArea}
            counts={counts}
            link={link}
            sync={sync}
            monitoring={data?.monitoring ?? false}
            mapFilters={filters}
            drawing={drawMode !== null}
            onActivate={setActiveArea}
            onChange={changeArea}
            onDelete={deleteArea}
            onFit={(id) => {
              const a = areas.find((x) => x.id === id);
              if (a && mapVisible) api.current?.fitArea(a.geometry);
              if (mobile) setSheetOpen(false);
            }}
            onCenter={(id) => {
              const a = areas.find((x) => x.id === id),
                c = api.current?.center();
              if (a?.geometry.kind === "circle" && c)
                setGeometry(id, { ...a.geometry, center: c });
            }}
            onStartDraw={(m) => {
              if (view === "list") setView("both");
              startDraw(m);
            }}
            onSave={() => setSaveOpen(true)}
          />
        )}
      </div>
    </>
  );

  return (
    <main
      id="main"
      className={`ls-page view-${view}${mobile ? " mobile" : ""}`}
      style={{ "--ls-top": `${top}px` } as React.CSSProperties}
    >
      <h1 className="sr-only">Fasteignir til sölu</h1>
      <div className="ls-topbar panel" ref={topbar}>
        <div className="ls-topbar-row">
          <span className="ls-title">
            <strong>Fasteignir til sölu</strong>
            <span className="micro">Ásett verð í auglýsingum</span>
          </span>
          {!mobile && filterControls}
          {mobile && (
            <button
              className="ls-filter-toggle"
              onClick={() => setFiltersOpen(true)}
              aria-haspopup="dialog"
            >
              <SlidersHorizontal size={17} aria-hidden /> Síur
              {nFilters > 0 && <span className="filter-count">{nFilters}</span>}
            </button>
          )}
          {nFilters > 0 && !mobile && (
            <button
              className="text-button"
              onClick={() => setFilters(EMPTY_FILTERS)}
            >
              Hreinsa síur
            </button>
          )}
          <div className="segmented ls-view" role="group" aria-label="Sýn">
            {(
              [
                ["both", "Kort og listi", PanelRight],
                ["map", "Aðeins kort", MapIcon],
                ["list", "Aðeins listi", List],
              ] as const
            ).map(([v, label, Icon]) => (
              <button
                key={v}
                className={view === v ? "active" : ""}
                aria-pressed={view === v}
                onClick={() => {
                  setView(v);
                  if (v === "list") setDrawMode(null);
                }}
                title={label}
              >
                <Icon size={16} aria-hidden />
                <span className="ls-view-label">{label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {mobile && filtersOpen && (
        <div
          className="ls-drawer"
          role="dialog"
          aria-modal="true"
          aria-label="Síur"
        >
          <div className="ls-drawer-head">
            <strong>Síur</strong>
            <button
              className="icon-button"
              onClick={() => setFiltersOpen(false)}
              aria-label="Loka síum"
            >
              <X size={20} />
            </button>
          </div>
          {filterControls}
          <div className="ls-drawer-actions">
            <button
              className="primary-button"
              onClick={() => setFiltersOpen(false)}
            >
              Sýna {filtered.length} eignir
            </button>
            {nFilters > 0 && (
              <button
                className="text-button"
                onClick={() => setFilters(EMPTY_FILTERS)}
              >
                Hreinsa síur
              </button>
            )}
          </div>
        </div>
      )}

      {data?.fixture && (
        <div className="ls-banner fixture" role="note">
          <AlertTriangle size={17} aria-hidden />
          <span>
            <strong>Prófunargögn.</strong> Eignirnar eru tilbúnar til prófunar
            og eru ekki til sölu.
          </span>
        </div>
      )}
      {staleSources.length > 0 && (
        <div className="ls-banner stale" role="alert">
          <AlertTriangle size={17} aria-hidden />
          <span>
            <strong>Gögnin eru ekki nýleg.</strong> Síðasta tókst samstilling
            við{" "}
            {staleSources
              .map(
                (s) =>
                  `${s.attribution} ${s.lastSuccess ? dateTime(s.lastSuccess) : "aldrei"}`,
              )
              .join(", ")}
            . Eignir kunna að hafa selst eða verið teknar úr sölu og
            tilkynningar bíða þar til gögnin eru uppfærð.
          </span>
        </div>
      )}

      {mapVisible && (
        <div className="ls-map">
          <TilSoluMap
            listings={filtered}
            selected={selected}
            hovered={hovered}
            onSelect={select}
            onBounds={setBounds}
            areas={areas}
            activeArea={activeArea}
            onActivateArea={(id) => {
              setActiveArea(id);
              setTab("watch");
              if (view === "map") setView("both");
            }}
            drawMode={drawMode}
            onDrawn={addArea}
            onAreaGeometry={setGeometry}
            onDraftVertices={setVertices}
            onMessage={(text) => setMessage({ text })}
            cover={cover}
            apiRef={api}
          />
          <div
            className="ls-draw-toolbar panel"
            role="toolbar"
            aria-label="Teikna vaktarsvæði"
          >
            <button
              className={drawMode === "circle" ? "active" : ""}
              aria-pressed={drawMode === "circle"}
              onClick={() =>
                drawMode === "circle" ? setDrawMode(null) : startDraw("circle")
              }
              disabled={areas.length >= MAX_AREAS}
            >
              <Circle size={18} aria-hidden />
              <span>Teikna hring</span>
            </button>
            <button
              className={drawMode === "polygon" ? "active" : ""}
              aria-pressed={drawMode === "polygon"}
              onClick={() =>
                drawMode === "polygon"
                  ? setDrawMode(null)
                  : startDraw("polygon")
              }
              disabled={areas.length >= MAX_AREAS}
            >
              <Hexagon size={18} aria-hidden />
              <span>Teikna svæði</span>
            </button>
          </div>
          {drawMode && (
            <div className="ls-draw-hint panel" role="status">
              {drawMode === "circle" ? (
                <p>
                  <strong>Smelltu og dragðu</strong> út frá miðju hverfisins.
                  Eða pikkaðu einu sinni fyrir hring í hæfilegri stærð.
                </p>
              ) : (
                <p>
                  <strong>Smelltu á hornpunkta</strong> svæðisins ({vertices}{" "}
                  {vertices === 1 ? "punktur" : "punktar"}). Smelltu á fyrsta
                  punktinn eða „Ljúka“ til að loka.
                </p>
              )}
              <div className="ls-draw-actions">
                {drawMode === "polygon" && (
                  <>
                    <button
                      className="primary-button"
                      disabled={vertices < 3}
                      onClick={() => api.current?.finishPolygon()}
                    >
                      Ljúka svæði
                    </button>
                    <button
                      className="text-button"
                      disabled={!vertices}
                      onClick={() => api.current?.undoVertex()}
                    >
                      Afturkalla punkt
                    </button>
                  </>
                )}
                {drawMode === "circle" && (
                  <button
                    className="text-button"
                    onClick={() => {
                      const c = api.current?.center();
                      if (c)
                        addArea({
                          kind: "circle",
                          center: c,
                          radius: api.current!.suggestedRadius(),
                        });
                    }}
                  >
                    Hringur um miðju kortsins
                  </button>
                )}
                <button
                  className="text-button"
                  onClick={() => setDrawMode(null)}
                >
                  Hætta við
                </button>
              </div>
            </div>
          )}
          {data?.state === "none" && !drawMode && (
            <div className="ls-nodata panel" role="status">
              <Info size={20} aria-hidden />
              <div>
                <strong>Engar auglýsingar tengdar enn</strong>
                <p>
                  Fasteign birtir aðeins auglýsingar frá veitum sem hafa veitt
                  leyfi til þess, og engin slík veita er tengd enn. Þú getur
                  samt teiknað vaktarsvæði og geymt þau í þessum vafra.
                </p>
                <Link className="inline-link" href="/eignavakt">
                  Nánar um eignavaktina
                </Link>
              </div>
            </div>
          )}
          {selected && !detail && previewListings.length > 0 && (
            <ListingPreview
              listings={[
                byKey.get(selected)!,
                ...previewListings.filter((l) => l.key !== selected),
              ].filter(Boolean)}
              now={now}
              sourceName={sourceName}
              onClose={() => select(null)}
              onDetails={openDetail}
              onPick={(k) => setSelected(k)}
            />
          )}
        </div>
      )}

      {loadError && (
        <div className="error-banner ls-error" role="alert">
          {loadError}{" "}
          <button className="text-button" onClick={load}>
            Reyna aftur
          </button>
        </div>
      )}

      {view !== "map" &&
        (mobile && view === "both" ? (
          <section
            className={`ls-sheet${sheetOpen ? " open" : ""}`}
            aria-label="Niðurstöður og vaktarsvæði"
          >
            <button
              className="ls-sheet-handle"
              aria-expanded={sheetOpen}
              onClick={() => setSheetOpen(!sheetOpen)}
            >
              <span className="ls-sheet-grip" aria-hidden />
              <span>
                <strong>{inView.length}</strong> eignir · {areas.length}{" "}
                vaktarsvæði
              </span>
              <span className="micro">{sheetOpen ? "Fela" : "Sýna"}</span>
            </button>
            {sheetOpen && <div className="ls-sheet-body">{panel}</div>}
          </section>
        ) : (
          <aside
            className={`ls-panel panel${view === "list" ? " wide" : ""}`}
            aria-label="Niðurstöður og vaktarsvæði"
          >
            {panel}
          </aside>
        ))}

      {message && (
        <div className="ls-toast" role="status">
          {message.text}
          {message.undo && (
            <button className="text-button" onClick={message.undo}>
              Afturkalla
            </button>
          )}
          <button
            className="icon-button"
            onClick={() => setMessage(null)}
            aria-label="Loka skilaboðum"
          >
            <X size={16} />
          </button>
        </div>
      )}

      <SaveDialog
        open={saveOpen}
        areas={areas}
        monitoring={data?.monitoring ?? false}
        onClose={() => setSaveOpen(false)}
      />
    </main>
  );
}
