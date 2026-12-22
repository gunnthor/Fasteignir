"use client";
// Listing presentation: list rows, the map preview and the detail view with
// clearly separated asking price, registered sales and model estimate.
import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowLeft, ExternalLink, MapPin, X } from "lucide-react";
import type { PublicListing } from "@/lib/listing-api";
import { STATUS_LABEL, TYPE_LABEL, addressLine, isListed } from "@/lib/listing-types";
import { ListingHistory } from "./listing-history";
import type { ConfirmedSale } from "@/lib/listing-history";
import { date, money, num, ppm } from "@/lib/format";

// The advertisement: this site's page when the listing comes from the
// database (D31, D32), otherwise the source's page in a new tab.
function AdLink({ l }: { l: PublicListing }) {
  if (l.adPage)
    return (
      <Link className="primary-link" href={l.adPage} data-testid="ad-page-link">
        Skoða auglýsingu
      </Link>
    );
  return (
    <a
      className="primary-link"
      href={l.url}
      target="_blank"
      rel="noopener noreferrer"
    >
      Skoða auglýsingu <ExternalLink size={15} aria-hidden />
    </a>
  );
}

const DAY = 86_400_000;
export const street = (l: PublicListing) =>
  [l.address.street, l.address.number].filter(Boolean).join(" ");
const place = (l: PublicListing) =>
  [
    l.address.unit,
    [l.address.postcode, l.address.municipality].filter(Boolean).join(" "),
  ]
    .filter(Boolean)
    .join(" · ");
const askingPpm = (l: PublicListing) =>
  l.price !== null && l.size ? Math.round(l.price / l.size) : null;

// "18. okt. 2026 kl. 14:05" (Iceland is UTC all year).
export const dateTime = (s: string | null) =>
  s ? `${date(s)} kl. ${s.slice(11, 16)}` : "—";

export function Badges({ l, now }: { l: PublicListing; now: number }) {
  const out: [string, string][] = [];
  if (l.fixture) out.push(["fixture", "Prófunargögn"]);
  if (isListed(l) && !l.baseline && now - Date.parse(l.firstSeen) < 3 * DAY)
    out.push(["new", "Ný"]);
  if (l.status === "reserved") out.push(["muted", "Í söluferli"]);
  if (l.status === "unknown") out.push(["muted", "Staða óstaðfest"]);
  if (l.openHouse && Date.parse(l.openHouse.start) > now - DAY)
    out.push(["open", "Opið hús"]);
  if (l.price !== null && l.priceHistory.length > 1) {
    const [prev, last] = l.priceHistory.slice(-2);
    out.push([
      "muted",
      last.price < prev.price ? "Verð lækkað" : "Verð hækkað",
    ]);
  }
  if (!l.location) out.push(["warn", "Staðsetning óþekkt"]);
  else if (l.location.precision === "approximate")
    out.push(["warn", "Staðsetning áætluð"]);
  if (!out.length) return null;
  return (
    <span className="ls-badges">
      {out.map(([kind, text]) => (
        <span key={text} className={`ls-badge ${kind}`}>
          {text}
        </span>
      ))}
    </span>
  );
}

export function facts(l: PublicListing) {
  return [
    l.type ? TYPE_LABEL[l.type] : null,
    l.size !== null ? `${num(l.size)} m²` : null,
    l.rooms !== null ? `${l.rooms} herb.` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function ListingCard({
  l,
  active,
  now,
  sourceName,
  onSelect,
  onHover,
  onDetails,
}: {
  l: PublicListing;
  active: boolean;
  now: number;
  sourceName: string;
  onSelect: () => void;
  onHover: (on: boolean) => void;
  onDetails: () => void;
}) {
  return (
    <li
      className={`ls-card${active ? " active" : ""}`}
      data-key={l.key}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
    >
      <button
        className="ls-card-main"
        onClick={onSelect}
        aria-pressed={active}
        aria-label={`${street(l)}, ásett verð ${money(l.price)}`}
      >
        <span className="ls-card-top">
          <strong>{street(l)}</strong>
          <span className="ls-price">{money(l.price)}</span>
        </span>
        <span className="ls-card-place">{place(l)}</span>
        <span className="ls-card-facts">
          {facts(l) || "Upplýsingar vantar"}
          {askingPpm(l) !== null && <span> · {ppm(askingPpm(l))}</span>}
        </span>
        <Badges l={l} now={now} />
      </button>
      <span className="ls-card-foot">
        <span className="micro">
          {sourceName} ·{" "}
          {l.lastVerified
            ? `staðfest ${date(l.lastVerified)}`
            : "staða óstaðfest"}
        </span>
        <button className="text-button" onClick={onDetails}>
          Nánar
        </button>
      </span>
    </li>
  );
}

export function ListingPreview({
  listings,
  now,
  sourceName,
  onClose,
  onDetails,
  onPick,
}: {
  listings: PublicListing[];
  now: number;
  sourceName: (l: PublicListing) => string;
  onClose: () => void;
  onDetails: (key: string) => void;
  onPick: (key: string) => void;
}) {
  const [l, ...rest] = listings;
  return (
    <section className="ls-preview panel" aria-label="Valin eign">
      <button
        className="icon-button ls-preview-close"
        onClick={onClose}
        aria-label="Loka"
      >
        <X size={18} />
      </button>
      {l.image && (
        // Hotlinked only when the provider licence allows it; never cached.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          className="ls-preview-image"
          src={l.image}
          alt=""
          referrerPolicy="no-referrer"
        />
      )}
      <span className="eyebrow">ÁSETT VERÐ</span>
      <p className="ls-preview-price">{money(l.price)}</p>
      <h2>{street(l)}</h2>
      <p className="ls-card-place">{place(l)}</p>
      <p className="ls-card-facts">
        {facts(l) || "Upplýsingar vantar"}
        {l.bedrooms !== null && ` · ${l.bedrooms} svefnherb.`}
        {askingPpm(l) !== null && ` · ${ppm(askingPpm(l))}`}
      </p>
      <Badges l={l} now={now} />
      <p className="micro">
        {STATUS_LABEL[l.status]} · {sourceName(l)} · síðast staðfest{" "}
        {l.lastVerified ? date(l.lastVerified) : "—"}
      </p>
      <div className="ls-preview-actions">
        <AdLink l={l} />
        <button className="text-button" onClick={() => onDetails(l.key)}>
          Nánar og söguleg gögn
        </button>
      </div>
      {rest.length > 0 && (
        <div className="ls-preview-more">
          <p className="micro">
            {rest.length === 1
              ? "Ein önnur eign"
              : `${rest.length} aðrar eignir`}{" "}
            á sama staðfangi:
          </p>
          <ul>
            {rest.map((o) => (
              <li key={o.key}>
                <button className="text-button" onClick={() => onPick(o.key)}>
                  {[o.address.unit, money(o.price), facts(o)]
                    .filter(Boolean)
                    .join(" · ")}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

type EstimateResponse = {
  available: boolean;
  count: number;
  central?: number;
  low?: number;
  high?: number;
  confidence?: "moderate" | "low";
  reason?: string;
  comparables?: {
    sale: {
      address: string;
      date: string;
      price: number;
      area: number;
      ppm: number;
    };
  }[];
  error?: string;
};

// HMS context for a listing: only when the listing states everything the
// comparable-sales model needs; nothing is guessed.
function HmsContext({ l }: { l: PublicListing }) {
  const type =
    l.type === "apartment"
      ? "apartment"
      : l.type === "house" || l.type === "terraced"
        ? "house"
        : null;
  const params =
    type && l.address.postcode && l.size && l.size >= 10 && l.rooms && l.built
      ? new URLSearchParams({
          ...(l.fastnum ? {propertyId: l.fastnum} : {}),
          postcode: l.address.postcode,
          type,
          area: String(l.size),
          rooms: String(Math.min(20, Math.max(1, l.rooms))),
          built: String(l.built),
        })
      : null;
  const [result, setResult] = useState<EstimateResponse | null>(null);
  useEffect(() => {
    if (!params) return;
    const controller = new AbortController();
    fetch(`/api/estimate?${params}`, { signal: controller.signal })
      .then((r) => r.json())
      .then(setResult)
      .catch(() => {
        if (!controller.signal.aborted) setResult({available:false,count:0,error:"Ekki tókst að sækja verðmat."});
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params?.toString()]);
  const missing = [
    !type && "tegund",
    !l.address.postcode && "póstnúmer",
    !l.size && "stærð",
    !l.rooms && "herbergjafjölda",
    !l.built && "byggingarár",
  ].filter(Boolean);
  return (
    <section className="ls-context" aria-labelledby="ls-context-title">
      <h3 id="ls-context-title">Til samanburðar: þinglýstar sölur (HMS)</h3>
      <p className="micro">
        Þetta eru aðskilin gögn: kaupverð úr þinglýstum samningum og verðmat
        reiknað úr þeim. Mismunur á ásettu verði og verðmati segir ekki til um
        hvort eign sé of- eða vanverðlögð.
      </p>
      {!params ? (
        <p className="notice">
          Verðmat er ekki reiknað því auglýsinguna vantar {missing.join(", ")}.
        </p>
      ) : !result ? (
        <p className="micro">Sæki söguleg gögn…</p>
      ) : !result.available || result.central == null ? (
        <p className="notice">
          {result.reason ?? result.error ?? "Of fáar sambærilegar sölur."}
        </p>
      ) : (
        <>
          <div className="ls-context-block">
            <span className="eyebrow">VERÐMAT FASTEIGNAR (LÍKAN)</span>
            <strong>
              {money(result.low!)} – {money(result.high!)}
            </strong>
            <span className="micro">
              Miðgildi {money(result.central)} · {result.count} sambærilegar
              sölur · {result.confidence === "moderate" ? "miðlungs" : "lítil"}{" "}
              vissa
            </span>
          </div>
          <span className="eyebrow">
            SAMBÆRILEGAR SÖLUR (ÞINGLÝST KAUPVERÐ)
          </span>
          <ul className="ls-comparables">
            {result.comparables?.slice(0, 5).map((c, i) => (
              <li key={i}>
                <span>{c.sale.address}</span>
                <span>
                  {date(c.sale.date)} · {money(c.sale.price)} ·{" "}
                  {num(c.sale.area)} m²
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="ls-context-links">
        {l.fastnum && (
          <Link href={`/eign/${l.fastnum}`}>Sölusaga eignar →</Link>
        )}
        <Link href={l.fastnum ? `/verdmat?property=${l.fastnum}` : "/verdmat"}>
          Verðmat og forsendur →
        </Link>
        {l.address.postcode && type && (
          <Link
            href={`/markadur?${new URLSearchParams({ postcode: l.address.postcode, type })}`}
          >
            Söluverð í {l.address.postcode} →
          </Link>
        )}
      </p>
    </section>
  );
}

export function ListingDetail({
  l,
  now,
  sourceName,
  syncedAt,
  sale,
  onBack,
  onShowOnMap,
}: {
  l: PublicListing;
  now: number;
  sourceName: string;
  syncedAt: string | null;
  sale?: ConfirmedSale | null;
  onBack: () => void;
  onShowOnMap: (() => void) | null;
}) {
  const rows: [string, string][] = [
    ["Tegund", l.type ? TYPE_LABEL[l.type] : "Ekki gefið upp"],
    ["Stærð", l.size !== null ? `${num(l.size)} m²` : "Ekki gefið upp"],
    ["Herbergi", l.rooms !== null ? String(l.rooms) : "Ekki gefið upp"],
    [
      "Svefnherbergi",
      l.bedrooms !== null ? String(l.bedrooms) : "Ekki gefið upp",
    ],
    ["Byggingarár", l.built !== null ? String(l.built) : "Ekki gefið upp"],
    ["Heimilisfang", addressLine(l)],
  ];
  if (l.agency) rows.push(["Fasteignasala", l.agency]);
  if (isListed(l) && l.openHouse)
    rows.push([
      "Opið hús",
      `${dateTime(l.openHouse.start)}${l.openHouse.end ? `–${l.openHouse.end.slice(11, 16)}` : ""}`,
    ]);
  return (
    <article className="ls-detail" aria-labelledby="ls-detail-title">
      <button className="text-button" onClick={onBack}>
        <ArrowLeft size={16} aria-hidden /> Til baka í lista
      </button>
      <Badges l={l} now={now} />
      <h2 id="ls-detail-title">{street(l)}</h2>
      <p className="ls-card-place">{place(l)}</p>
      <div className="ls-asking">
        <span className="eyebrow">{isListed(l) ? "ÁSETT VERÐ (AUGLÝSING)" : "SÍÐASTA SKRÁÐA ÁSETTA VERÐ"}</span>
        <strong>{money(l.price)}</strong>
        {askingPpm(l) !== null && (
          <span className="micro">{ppm(askingPpm(l))}</span>
        )}
      </div>
      <dl className="ls-facts">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <div className="ls-freshness">
        <p>
          <strong>{STATUS_LABEL[l.status]}</strong>
          {l.providerStatus && ` (auglýsandi: „${l.providerStatus}“)`}
        </p>
        <p className="micro">
          Heimild: {sourceName} · fyrst séð {dateTime(l.firstSeen)} · síðast
          staðfest {dateTime(l.lastVerified)} · Fasteign samstillti síðast{" "}
          {dateTime(syncedAt)}
        </p>
        <p className="micro">
          Auglýst eign er ekki endilega óseld. Staðan er eins og auglýsandinn
          gaf hana upp við síðustu samstillingu.
        </p>
        {!l.location ? (
          <p className="micro">
            Staðsetning kemur ekki fram í auglýsingunni; eignin er ekki á
            kortinu.
          </p>
        ) : (
          l.location.precision === "approximate" && (
            <p className="micro">
              Staðsetning er áætluð. Eignin er ekki tekin með í vöktun svæða.
            </p>
          )
        )}
      </div>
      <div className="ls-preview-actions">
        <AdLink l={l} />
        {onShowOnMap && (
          <button className="text-button" onClick={onShowOnMap}>
            <MapPin size={15} aria-hidden /> Sýna á korti
          </button>
        )}
      </div>
      <ListingHistory listing={l} sale={sale} />
      <HmsContext key={l.key} l={l} />
    </article>
  );
}
