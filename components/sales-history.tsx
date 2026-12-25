// Server-rendered property sales timeline. No client JavaScript.
import Link from "next/link";
import { ArrowUpRight, Info, ShieldCheck, TriangleAlert } from "lucide-react";
import {
  date,
  money,
  num,
  numberIS,
  percent,
  ppm,
  sqm,
  year,
} from "@/lib/format";
import { distributionLink } from "@/lib/share";
import type { Caveat, Change, DescribedHistory, Step } from "@/lib/history";
import type { PropertyRecord, PropertyResult } from "@/lib/properties";
import {
  decodeUnitCode,
  formatUnitCode,
  unitLabel,
  type UnitStatus,
} from "@/lib/units";

const CAVEAT: Record<Caveat, string> = {
  no_price: "Kaupverð vantar í skrána.",
  bundle: "Samningurinn náði yfir fleiri eignir; verðið á við þær allar.",
  unsuitable:
    "HMS merkir samninginn ónothæfan til verðviðmiðunar (t.d. óvenjuleg kjör eða tengdir aðilar).",
  incomplete: "Eignin var ekki skráð fullbúin við sölu.",
  extreme: "Fermetraverð var langt utan þess sem algengt var á svæðinu það ár.",
};
const CHANGE: Record<Change, (a: Step["sale"], b: Step["sale"]) => string> = {
  unit: (a, b) =>
    `Einingarmerking (FEPILOG) breyttist úr ${code(a.unitCode)} í ${code(b.unitCode)}. HMS endurskráir merkingar t.d. þegar matshlutar eru sameinaðir eða þeim skipt.`,
  area: (a, b) => `Skráð stærð breyttist úr ${sqm(a.area)} í ${sqm(b.area)}.`,
  type: () => "Skráð tegund eignar breyttist.",
  rooms: (a, b) =>
    `Herbergjafjöldi breyttist úr ${num(a.rooms)} í ${num(b.rooms)}.`,
  built: (a, b) =>
    `Byggingarár breyttist úr ${year(a.built)} í ${year(b.built)}.`,
};
const TYPE = { apartment: "Fjölbýli", house: "Sérbýli", other: "Annað" };
// "01-0201", the raw value when it is not a six-digit code, or "vantar".
function code(raw: string) {
  const u = decodeUnitCode(raw);
  // Non-breaking hyphen keeps "01-0302" on one line.
  return u
    ? formatUnitCode(u).replace("-", "‑")
    : raw.trim()
      ? `„${raw.trim()}“`
      : "vantar";
}
const UNIT_STATUS: Record<UnitStatus, string> = {
  unique:
    "Merkingin er ekki skráð á aðra eign á sama staðfangi, svo hún greinir eignina frá nágrönnum hennar í kaupskrá.",
  shared_code:
    "Fleiri en ein eign á sama staðfangi hefur sömu merkingu í kaupskrá. Ekki er hægt að greina þær í sundur af merkingunni einni; berðu saman stærð og fastanúmer.",
  missing:
    "Engin einingarmerking er skráð. Eignin er aðeins auðkennd með fastanúmeri.",
  uninterpretable:
    "Merkingin er ekki á stöðluðu sex stafa formi og er því sýnd óbreytt, án túlkunar.",
};

type Unit = PropertyResult & { siblings: PropertyRecord[] };
function UnitPanel({ unit, latest }: { unit: Unit; latest: string }) {
  const u = decodeUnitCode(unit.unitCode),
    others = unit.siblings.filter((s) => s.propertyId !== unit.propertyId),
    // Reykjavík homes never sold since 2006 (D44) are listed too.
    register = unit.siblings.some((s) => s.source === "register");
  return (
    <section className="panel unit-panel" aria-labelledby="unit-title">
      <h2 id="unit-title">Eining og staðfang</h2>
      <p>
        <strong>{unitLabel(unit.unitCode)}</strong>
        {u && (
          <small>
            {" "}
            (matshluti {u.building}, eignarhaldsnúmer {u.floor}
            {u.position} skv. merkingu HMS)
          </small>
        )}
      </p>
      <p className={unit.unitStatus === "unique" ? "micro" : "notice"}>
        {unit.unitStatus !== "unique" && <TriangleAlert size={14} />}{" "}
        {UNIT_STATUS[unit.unitStatus]}
      </p>
      {latest !== unit.unitCode && (
        <p className="micro">
          Nýjasti kaupsamningur skráir merkinguna {code(latest)}.
        </p>
      )}
      {unit.addressUnits !== null && others.length > 0 && (
        <details className="unit-siblings" open={others.length <= 6}>
          <summary>
            {others.length === 1
              ? "Ein önnur eign"
              : `${others.length} aðrar eignir`}{" "}
            á sama staðfangi{register ? "" : " í kaupskrá"}
          </summary>
          <ul>
            {unit.siblings.map((s) => (
              <li
                key={s.propertyId}
                aria-current={s.propertyId === unit.propertyId || undefined}
              >
                {s.propertyId === unit.propertyId ? (
                  <strong>
                    {code(s.unitCode)} · {sqm(s.area)} · þessi eign
                  </strong>
                ) : (
                  <Link href={`/eign/${s.propertyId}`}>
                    {code(s.unitCode)} · {sqm(s.area)}
                    {s.rooms ? ` · ${num(s.rooms)} herb.` : ""} · fastanúmer{" "}
                    {s.propertyId}
                  </Link>
                )}
              </li>
            ))}
          </ul>
          <p className="micro">
            {register
              ? "Eignir sem hafa verið seldar frá 2006 eru úr kaupskrá HMS; aðrar íbúðir úr fasteignaskrá Reykjavíkurborgar."
              : "Aðeins eignir sem hafa verið seldar frá 2006 eru í kaupskrá."}{" "}
            Hæð og rými eru skráningarnúmer HMS, ekki endilega hæð eins og hún
            er nefnd í húsinu.
          </p>
        </details>
      )}
    </section>
  );
}

const STATUS = {
  confirmed: {
    icon: ShieldCheck,
    title: "Samfelld sölusaga",
    text: (n: number) =>
      `${n} skráðir samningar með sama fastanúmeri. Einingarnúmer, stærð og tegund eru óbreytt milli samninga, svo líklega er um sömu eign að ræða.`,
  },
  uncertain: {
    icon: TriangleAlert,
    title: "Óviss samsvörun",
    text: (n: number) =>
      `${n} skráðir samningar með sama fastanúmeri, en einingarnúmer, stærð eða tegund breyttist á milli þeirra. Eignin kann að hafa verið stækkuð, sameinuð eða endurskráð; berðu verð saman með varúð.`,
  },
  single: {
    icon: Info,
    title: "Engin fyrri sala skráð",
    text: () =>
      "Aðeins einn kaupsamningur um þetta fastanúmer er í kaupskrá HMS (frá 2006). Ekki er hægt að sýna verðbreytingu.",
  },
  none: {
    icon: Info,
    title: "Engin skráð sala",
    text: () =>
      "Enginn kaupsamningur um þetta fastanúmer er í kaupskrá HMS (frá 2006). Stærð, herbergi, byggingarár og fasteignamat koma úr fasteignaskrá Reykjavíkurborgar (Landupplýsingakerfi Reykjavíkur).",
  },
} as const;

function StepCard({
  step,
  prior,
  postcode,
}: {
  step: Step;
  prior?: Step["sale"];
  postcode: string;
}) {
  const s = step.sale,
    p = step.previous;
  return (
    <li className="history-step panel">
      <div className="history-step-head">
        <div>
          <span className="eyebrow">Undirritaður</span>
          <h3>{date(s.date)}</h3>
          <small>Þinglýstur {s.registered ? date(s.registered) : "—"}</small>
        </div>
        <div className="history-price">
          <strong>{s.price > 0 ? money(s.price) : "—"}</strong>
          <span>{step.ppm ? ppm(step.ppm) : "Fermetraverð á ekki við"}</span>
        </div>
      </div>
      <p className="history-attrs">
        {TYPE[s.type]} · {sqm(s.area)} · {num(s.rooms)} herb. · byggt{" "}
        {year(s.built)} · merking {code(s.unitCode)}
        {s.valuation ? ` · fasteignamat við sölu ${money(s.valuation)}` : ""}
      </p>
      {p ? (
        <div className={`history-change ${p.uncertain ? "uncertain" : ""}`}>
          <strong>
            {p.change >= 0 ? "+" : "−"}
            {money(Math.abs(p.change))} ({percent(p.percent)})
          </strong>{" "}
          í nafnverði frá sölu {date(p.date)} ({numberIS(p.years, 1)} ár á
          milli)
          {p.ppmPercent !== null && (
            <> · fermetraverð {percent(p.ppmPercent)}</>
          )}
          {p.skipped > 0 && (
            <small>
              Borið saman við síðustu sölu með sambærilegt verð;{" "}
              {p.skipped === 1 ? "einum samningi" : `${p.skipped} samningum`} á
              milli var sleppt.
            </small>
          )}
          {prior &&
            p.differences.map((d) => (
              <small key={d}>
                <TriangleAlert size={13} /> {CHANGE[d](prior, s)}
              </small>
            ))}
          {p.uncertain && !p.differences.length && (
            <small>
              <TriangleAlert size={13} /> Annar samninganna er óvenjulegur
              (ófullbúin eign eða öfgagildi); samanburðurinn er óviss.
            </small>
          )}
        </div>
      ) : step.noComparison === "not_comparable" ? (
        <p className="micro">
          Engin verðbreyting reiknuð: verð þessa samnings er ekki sambærilegt.
        </p>
      ) : step.noComparison === "no_comparable_earlier" ? (
        <p className="micro">
          Engin verðbreyting reiknuð: enginn fyrri samningur hefur sambærilegt
          verð.
        </p>
      ) : null}
      {step.caveats.map((c) => (
        <p key={c} className="history-caveat">
          <Info size={14} /> {CAVEAT[c]}
          {c === "bundle" && s.bundleTypes.length > 0 && (
            <> Aðrar eignir: {s.bundleTypes.join(", ")}.</>
          )}
        </p>
      ))}
      {s.duplicates.length > 0 && (
        <p className="history-caveat">
          <Info size={14} /> Sami samningur virðist skráður{" "}
          {s.duplicates.length + 1} sinnum (sama dagsetning og verð); hann er
          aðeins talinn einu sinni.
        </p>
      )}
      <p className="history-links">
        <small>Færsla {s.id}</small>
        {s.price > 0 && !s.bundle && !s.unsuitable && (
          <Link href={distributionLink({ ...s, postcode })}>
            Hvar lá verðið? →
          </Link>
        )}
      </p>
    </li>
  );
}

export function SalesHistory({
  history,
  unit,
  overview,
  children,
  sections,
}: {
  history: DescribedHistory;
  unit?: Unit | null;
  // The property overview (§19 "Yfirlit"), shown first.
  overview?: React.ReactNode;
  // Sections after the sales history (advertisements, valuation, …).
  children?: React.ReactNode;
  // In-page navigation (§19): [anchor id, label] of the sections shown.
  sections?: [string, string][];
}) {
  const status = STATUS[history.status],
    Icon = status.icon,
    latest = history.latest;
  const statusBox = (
    <div className={`history-status panel status-${history.status}`}>
      <Icon size={22} />
      <div>
        <h2>{status.title}</h2>
        <p>{status.text(history.sales.length)}</p>
      </div>
    </div>
  );
  return (
    <main id="main" className="insight-page history-page">
      <nav className="breadcrumb" aria-label="Brauðmolar">
        <Link href="/eign">Sölusaga eignar</Link> <span aria-hidden>›</span>{" "}
        <span>{history.address}</span>
      </nav>
      <span className="eyebrow">
        {overview ? "UPPLÝSINGAR UM EIGN" : "SÖLUSAGA EIGNAR · KAUPSKRÁ HMS"}
      </span>
      <h1>{history.address}</h1>
      <p className="intro">
        {history.postcode} {history.municipalityName} · Fastanúmer{" "}
        {history.propertyId} · {unitLabel(latest?.unitCode ?? unit?.unitCode)}
      </p>
      {!overview && statusBox}
      {sections && sections.length > 1 && (
        <nav
          className="section-nav"
          aria-label="Efni síðunnar"
          data-testid="section-nav"
        >
          {sections.map(([id, label]) => (
            <a key={id} href={`#${id}`}>
              {label}
            </a>
          ))}
        </nav>
      )}
      {overview}
      {unit && (
        <UnitPanel unit={unit} latest={latest?.unitCode ?? unit.unitCode} />
      )}
      <div className="history-actions">
        <Link
          className="primary-button"
          href={`/verdmat?property=${history.propertyId}`}
        >
          Verðmeta eignina <ArrowUpRight size={16} />
        </Link>
        <Link
          className="text-button"
          href={`/vidhald?fastnum=${history.propertyId}`}
        >
          <ArrowUpRight size={15} /> Viðhaldsáætlun
        </Link>
        <Link className="text-button" href={`/?postcode=${history.postcode}`}>
          <ArrowUpRight size={15} /> Nýlegar sölur í {history.postcode} á korti
        </Link>
        <Link className="text-button" href={`/svaedi/${history.postcode}`}>
          <ArrowUpRight size={15} /> Svæðasíða {history.postcode}
        </Link>
        <Link className="text-button" href="/eign">
          Leita að annarri eign
        </Link>
      </div>
      {history.sales.length > 0 && (
        <p className="notice availability" role="note">
          <Info size={16} />
          <span>
            Fyrra söluverð er ekki endilega fyrra verðmæti sömu eignar.
            Endurbætur, viðbyggingar, breytt skipting eininga, ástand og
            óvenjuleg kjör geta skýrt muninn. Breytingar eru í nafnverði, ekki
            leiðréttar fyrir verðbólgu, og eru hvorki ávöxtun, verðþróun
            markaðarins né opinber verðvísitala.
          </span>
        </p>
      )}
      <h2 className="history-heading" id="kaupsaga">
        Skráðir kaupsamningar <small>nýjast fyrst</small>
      </h2>
      {overview && statusBox}
      {history.steps.length > 0 && (
        <ol className="history-list">
          {history.steps.map((step) => (
            <StepCard
              key={step.sale.id}
              step={step}
              postcode={history.postcode}
              prior={history.sales.find((s) => s.id === step.previous?.id)}
            />
          ))}
        </ol>
      )}
      {children}
      <details className="explainer">
        <summary>
          <Info size={14} /> Hvernig er sölusagan fundin?
        </summary>
        <p>
          Samningar eru tengdir saman með fastanúmeri (FASTNUM) í kaupskrá HMS.
          Fastanúmer getur haldist þótt eign breytist, svo einnig er borið saman
          einingarnúmer (FEPILOG), skráð stærð (frávik umfram 2 m² eða 5%, hvort
          sem er meira) og tegund. Samningur sem nær yfir fleiri eignir, eða sem
          HMS telur ekki nothæfan, er sýndur en ekki notaður til að reikna
          verðbreytingu. Sama sala sem skráð er tvisvar (sama dagsetning og
          verð) er talin einu sinni.
        </p>
        <p>
          Dagsetning undirritunar er dagur kaupsamnings; þinglýsing kemur
          venjulega nokkrum dögum síðar. Upplýsingar um kaupendur og seljendur
          eru ekki í gögnunum og eru ekki birtar.
        </p>
      </details>
    </main>
  );
}
