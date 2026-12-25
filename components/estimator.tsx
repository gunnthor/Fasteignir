"use client";
import { useState, useRef, useEffect, useCallback } from "react";
import Link from "next/link";
import { ArrowUpRight, ArrowRight, Info } from "lucide-react";
import type { Estimate } from "@/lib/analytics";
import { date, money, num, numberIS, ppm } from "@/lib/format";
import { unitLabel } from "@/lib/units";
import { PropertyLookup } from "./property-lookup";
import { OwnAssumptions } from "./valuation-assumptions";
import type { PropertyRecord } from "@/lib/properties";
import type { Blend } from "@/lib/valuation/blend";
import { parseAssumptionsParam } from "@/lib/valuation-inputs";
import {
  Comparables,
  Evidence,
  Sensitivity,
  type Backtest,
  type Scenario,
  type Subject,
} from "./valuation-evidence";
type Result = Estimate & {
  scenarios?: Scenario[];
  backtest: Backtest;
  // Comparables blended with the trained trees (D36); null when alone.
  blend?: Blend | null;
  // The fasteignamat the estimate used (D42) and where it came from.
  assessmentUsed?: {
    value: number;
    year: number;
    source: "register" | "entered";
  } | null;
};
// One decimal always, so the column lines up (numberIS drops a ",0").
const oneDecimal = (n: number) => {
  const s = numberIS(n, 1);
  return s.includes(",") ? s : `${s},0`;
};
const mkr = (n: number) => oneDecimal(n / 1e6);
const share = (n: number) => `${numberIS(n * 100, 0)}%`;
const METHODS = [
  ["ensemble", "Samsett mat (notað)"],
  ["comparables", "Sambærilegar sölur"],
  ["forest", "Verðlíkan (slembiskógur)"],
] as const;
const pctOf = (w: number) => `${numberIS(w * 100, 0)}%`;

// The combined estimate and its two parts side by side, each with how it
// did in the backtest (D38).
function Methods({
  blend,
  combined,
  tested,
}: {
  blend: Blend;
  combined: { central: number; low: number; high: number };
  tested: Result["backtest"]["methods"];
}) {
  const value = {
    ensemble: combined,
    comparables: blend.comparables,
    forest: blend.trees,
  };
  return (
    <div className="table-wrap methods-wrap">
      <table className="methods-table" data-testid="blend-parts">
        <caption>
          Þrjár aðferðir: samsetta matið er notað, hinar eru sýndar til
          samanburðar.
        </caption>
        <thead>
          <tr>
            <th scope="col">Aðferð</th>
            <th scope="col">Mat og bil, m.kr.</th>
            {tested && (
              <>
                <th scope="col">Skekkja í prófun</th>
                <th scope="col">Innan bils í prófun</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {METHODS.map(([key, label]) => {
            const v = value[key];
            const t = tested?.[key];
            return (
              <tr key={key} className={key === "ensemble" ? "in-use" : ""}>
                <th scope="row">{label}</th>
                <td>
                  {mkr(v.central)}
                  <small className="methods-range">
                    {mkr(v.low)}–{mkr(v.high)}
                  </small>
                </td>
                {t && (
                  <>
                    <td>{oneDecimal(t.medianAbsolutePercentageError)}%</td>
                    <td>{share(t.bandCoverage)}</td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function Estimator() {
  const form = useRef<HTMLFormElement>(null);
  const request = useRef(0);
  const [property, setProperty] = useState<PropertyRecord | null>(null);
  const [saved, setSaved] = useState<{
    propertyId: string;
    exclude: string[];
    assumptions: Record<string, string>;
  } | null>(null);
  const selectProperty = useCallback((p: PropertyRecord) => {
    request.current++;
    setLoading(false);
    setResult(null);
    setError("");
    setProperty(p);
    for (const key of ["postcode", "type", "area", "rooms", "built"] as const) {
      const input = form.current?.elements.namedItem(key) as
        HTMLInputElement | HTMLSelectElement | null;
      // A bundle contract's area is the whole contract's: leave it blank.
      if (input)
        input.value = key === "area" && p.bundle ? "" : String(p[key] ?? "");
    }
  }, []);
  useEffect(() => {
    const search = new URLSearchParams(window.location.search);
    const id = search.get("property");
    if (!id) return;
    // Personal corrections from Mínar eignir replace register values
    // (area, rooms, built, type) for this estimate only.
    const overrides: Record<string, string | number> = {};
    for (const key of ["area", "rooms", "built"] as const) {
      const v = Number(search.get(key));
      if (search.get(key) && Number.isFinite(v) && v > 0) overrides[key] = v;
    }
    const type = search.get("type");
    if (type === "apartment" || type === "house") overrides.type = type;
    // Exclusions and own assumptions saved on Mínar eignir (D40).
    const exclude = (search.get("exclude") ?? "")
      .split(",")
      .filter((k) => /^[\w-]{1,24}$/u.test(k))
      .slice(0, 50);
    const assumptions = parseAssumptionsParam(search.get("forsendur"));
    if (exclude.length || Object.keys(assumptions).length)
      setSaved({ propertyId: id, exclude, assumptions });
    const abort = new AbortController();
    fetch(`/api/properties?id=${encodeURIComponent(id)}`, {
      signal: abort.signal,
    })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw Error(d.error);
        selectProperty({ ...d.property, ...overrides });
        setAutoRun(true);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(e.message);
      });
    return () => abort.abort();
  }, [selectProperty]);
  const [result, setResult] = useState<Result | null>(null),
    [subject, setSubject] = useState<Subject | null>(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(""),
    // A property opened by fastanúmer from another page is unambiguous, so
    // its estimate runs at once instead of waiting for a second click.
    [autoRun, setAutoRun] = useState(false);
  // A fasteignamat the user typed, sent again with reruns (D42).
  const entered =
    result?.assessmentUsed?.source === "entered"
      ? result.assessmentUsed.value
      : undefined;
  useEffect(() => {
    if (!autoRun || !property) return;
    setAutoRun(false);
    const f = form.current;
    if (f?.checkValidity()) f.requestSubmit();
    else
      setError(
        "Upplýsingar um eignina eru ófullkomnar í kaupskrá. Fylltu inn það sem vantar og veldu „Skoða verðbil“.",
      );
  }, [autoRun, property]);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const generation = ++request.current;
    setLoading(true);
    setError("");
    setResult(null);
    const p = new URLSearchParams(
      new FormData(e.currentTarget) as unknown as Record<string, string>,
    );
    if (!p.get("propertyId")) p.delete("propertyId");
    if (!p.get("fasteignamat")?.trim()) p.delete("fasteignamat");
    p.set("sensitivity", "1");
    try {
      const r = await fetch(`/api/estimate?${p}`);
      const d = await r.json();
      if (!r.ok) throw Error(d.error);
      if (generation === request.current) {
        setSubject({
          postcode: p.get("postcode")!,
          type: p.get("type")!,
          area: Number(p.get("area")),
          rooms: Number(p.get("rooms")),
          built: Number(p.get("built")),
          propertyId: p.get("propertyId") ?? undefined,
        });
        setResult(d);
      }
    } catch (e) {
      if (generation === request.current) setError((e as Error).message);
    } finally {
      if (generation === request.current) setLoading(false);
    }
  }
  return (
    <main id="main" className="estimate-page">
      <span className="eyebrow">GAGNSÆTT VERÐMAT · TILRAUNAÚTGÁFA</span>
      <h1>
        Hvað gæti eignin mín
        <br />
        verið verðmæt?
      </h1>
      <p className="intro">
        Byrjaðu á því sem við vitum: hvað sambærileg heimili hafa raunverulega
        selst á.
      </p>
      <div className="estimate-layout">
        <form
          ref={form}
          className="estimate-form panel"
          onSubmit={submit}
          onChange={() => {
            request.current++;
            setLoading(false);
            setResult(null);
            setError("");
          }}
        >
          <PropertyLookup onSelect={selectProperty} />
          <input
            type="hidden"
            name="propertyId"
            value={property?.propertyId ?? ""}
          />
          {property && (
            <div className="notice">
              <strong>
                {property.address} · {property.postcode}
              </strong>
              <p>
                Fastanúmer {property.propertyId} ·{" "}
                {unitLabel(property.unitCode)}
              </p>
              <p>
                {property.source === "register"
                  ? "Upplýsingar úr fasteignaskrá Reykjavíkurborgar; eignin hefur ekki verið seld frá 2006. Yfirfarðu stærð, herbergi og byggingarár."
                  : `Upplýsingar úr samningi ${date(property.recordedAt)}. Yfirfarðu stærð, herbergi og byggingarár. Fyrri sölur þessarar eignar eru undanskildar matinu.`}
              </p>
              {property.bundle && (
                <p data-testid="bundle-note">
                  Síðasti kaupsamningur náði yfir fleiri en eina eign, svo
                  stærðin í honum er stærð allra eignanna saman. Sláðu inn stærð
                  þessarar eignar.
                </p>
              )}
              <p>
                <Link
                  className="text-link"
                  href={`/eign/${property.propertyId}`}
                >
                  {property.source === "register"
                    ? "Skoða eignina →"
                    : "Skoða sölusögu eignarinnar →"}
                </Link>
              </p>
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  setProperty(null);
                  setResult(null);
                  request.current++;
                  setLoading(false);
                }}
              >
                Hreinsa val á eign
              </button>
            </div>
          )}
          <h3>Segðu okkur frá eigninni</h3>
          <label>
            Póstnúmer
            <input
              name="postcode"
              placeholder="t.d. 108"
              required
              pattern="[0-9]{3}"
              maxLength={3}
              inputMode="numeric"
            />
          </label>
          <label>
            Tegund
            <select name="type">
              <option value="apartment">Fjölbýli</option>
              <option value="house">Sérbýli</option>
            </select>
          </label>
          <label>
            Stærð í m²
            <input
              name="area"
              type="number"
              min="10"
              max="1000"
              step="0.1"
              required
              placeholder="t.d. 90"
            />
          </label>
          <div className="range">
            <label>
              Herbergi
              <input
                name="rooms"
                type="number"
                min="1"
                max="20"
                required
                placeholder="3"
              />
            </label>
            <label>
              Byggingarár
              <input
                name="built"
                type="number"
                min="1000"
                max={new Date().getFullYear()}
                required
                placeholder="1980"
              />
            </label>
          </div>
          <label>
            Fasteignamat í kr. (valfrjálst)
            <input
              name="fasteignamat"
              inputMode="numeric"
              pattern="[0-9. ]{7,15}"
              placeholder={
                property ? "Lesið úr fasteignaskrá" : "t.d. 64.350.000"
              }
              disabled={Boolean(property)}
              data-testid="assessment-input"
            />
          </label>
          <button className="primary-button" disabled={loading}>
            {loading ? "Finn sambærilegar sölur…" : "Skoða verðbil"}
            <ArrowRight size={17} />
          </button>
          <p className="micro">
            Notar sama póstnúmer og eignartegund. Fasteignamat bætir matið
            mikið; þegar eign er valin er það lesið úr fasteignaskrá. Ástand
            eignar er ekki metið umfram það sem fasteignamatið nær.
          </p>
        </form>
        <div aria-live="polite">
          {error && (
            <p className="notice" role="alert">
              {error}
            </p>
          )}
          {result ? (
            result.available ? (
              <section className="estimate-result panel">
                <span className="eyebrow">
                  {result.blend
                    ? "VERÐBIL ÚR SAMBÆRILEGUM SÖLUM OG VERÐLÍKANI"
                    : "VERÐBIL ÚR SAMBÆRILEGUM SÖLUM"}
                </span>
                <div className="estimate-range">
                  {num(Math.floor(result.low / 1e6))}–
                  {num(Math.ceil(result.high / 1e6))} m.kr.
                </div>
                <p className="caption">
                  Miðpunktur: <strong>{money(result.central)}</strong>
                </p>
                <span className="confidence">
                  {result.confidence === "moderate"
                    ? "Miðlungs gagnastuðningur"
                    : "Veikur gagnastuðningur"}
                </span>
                <div className="stat-grid">
                  <div>
                    <span>Sambærilegar sölur</span>
                    <strong>{num(result.count)}</strong>
                  </div>
                  <div>
                    <span>
                      {result.blend
                        ? "Fermetraverð mats"
                        : "Vegið miðgildi á m²"}
                    </span>
                    <strong>{ppm(result.ppm)}</strong>
                  </div>
                </div>
                {result.blend ? (
                  <>
                    <Methods
                      blend={result.blend}
                      combined={result}
                      tested={result.backtest.methods}
                    />
                    <p className="notice">
                      Miðpunkturinn er vegið margfeldismeðaltal tveggja aðferða:
                      verðlíkans (slembiskógur ákvörðunartrjáa sem lært hefur af
                      öllum sölum síðustu fimm ára á höfuðborgarsvæðinu),{" "}
                      {pctOf(1 - result.blend.weight)} vægi, og vegins miðgildis
                      sambærilegra sala, {pctOf(result.blend.weight)} vægi.
                      Bilið er reiknað á sama hátt. Það er ekki staðfest
                      öryggisbil.
                    </p>
                    {result.assessmentUsed && (
                      <p className="micro" data-testid="assessment-used">
                        Fasteignamat {result.assessmentUsed.year}:{" "}
                        {money(result.assessmentUsed.value)}
                        {result.assessmentUsed.source === "register"
                          ? " (úr fasteignaskrá)"
                          : " (eins og þú slóst það inn)"}
                        .{" "}
                        {result.blend.assessed
                          ? "Verðlíkanið les það og sambærilegar sölur eru færðar til eftir því hvernig fasteignamat þeirra ber sig saman við þitt."
                          : "Líkanið gat ekki nýtt það og metur án þess."}
                      </p>
                    )}
                    <p className="micro">
                      Líkanið sér stærð, herbergi, byggingarár, tegund,
                      staðsetningu og, þegar þau eru þekkt, fasteignamat og hæð;
                      fasteignamatið ber með sér margt sem kaupskráin segir ekki
                      (staðsetningu í húsi, gæði, bílskúr og geymslur). Það sér
                      ekki ástand eða nýlegar framkvæmdir umfram það sem
                      fasteignamatið nær. Þjálfað {date(result.blend.trainedOn)}
                      . Í sögulegri prófun var verðlíkanið með minnsta skekkju
                      og lítið vægi sambærilegra sala kostaði nær ekkert; það
                      heldur matinu tengdu raunverulegum sölum í kring og
                      útilokanir þínar hafa áhrif. Við berum aðferðirnar áfram
                      saman á nýjum sölum.
                    </p>
                  </>
                ) : (
                  <>
                    <p className="notice">
                      Bilið nær frá 10. til 90. vegins hundraðshluta sambærilegs
                      fermetraverðs. Það er ekki staðfest öryggisbil eða
                      formlegt fasteignamat.
                    </p>
                    <p className="micro">
                      Vægi ræðst af stærð, herbergjum, byggingarári og tíma frá
                      sölu. Engin leiðrétting fyrir verðbólgu, ástandi eða
                      nýlegum framkvæmdum.
                    </p>
                  </>
                )}
                {subject && (
                  <>
                    <Evidence
                      result={result}
                      subject={subject}
                      backtest={result.backtest}
                      blended={Boolean(result.blend)}
                    />
                    {result.scenarios && (
                      <Sensitivity
                        key={JSON.stringify(subject)}
                        result={result}
                        subject={subject}
                        scenarios={result.scenarios}
                        fasteignamat={entered}
                      />
                    )}
                    <Comparables
                      key={`c${JSON.stringify(subject)}`}
                      result={result}
                      subject={subject}
                      fasteignamat={entered}
                      initialExcluded={
                        saved && saved.propertyId === subject.propertyId
                          ? saved.exclude
                          : undefined
                      }
                    />
                    <OwnAssumptions
                      key={`a${JSON.stringify(subject)}`}
                      central={result.central}
                      propertyId={subject.propertyId}
                      initial={
                        saved && saved.propertyId === subject.propertyId
                          ? saved.assumptions
                          : undefined
                      }
                    />
                    <nav className="context-links" aria-label="Skoða nánar">
                      <h3>Skoða markaðinn í kring</h3>
                      <Link
                        href={`/?${new URLSearchParams({ postcode: subject.postcode, type: subject.type })}`}
                      >
                        <ArrowUpRight size={15} /> Nýlegar sölur í{" "}
                        {subject.postcode} á korti
                      </Link>
                      <Link href={`/svaedi/${subject.postcode}`}>
                        <ArrowUpRight size={15} /> Svæðasíða {subject.postcode}:
                        verðþróun og umsvif
                      </Link>
                      <Link
                        href={`/markadur?${new URLSearchParams({ postcode: subject.postcode, type: subject.type, dist: "ppm", value: String(Math.round(result.ppm)) })}#dreifing`}
                      >
                        <ArrowUpRight size={15} /> Hvar liggur fermetraverðið í
                        dreifingu svæðisins?
                      </Link>
                      {subject.propertyId && (
                        <Link href={`/eign/${subject.propertyId}`}>
                          <ArrowUpRight size={15} /> Sölusaga eignarinnar
                        </Link>
                      )}
                    </nav>
                  </>
                )}
              </section>
            ) : (
              <section className="explanation panel">
                <Info />
                <h2>Gögnin eru of veik</h2>
                <p>{result.reason}</p>
                <p>
                  {result.count} sambærilegar sölur fundust. Við birtum ekki
                  tölu þegar úrtakið er of lítið.
                </p>
              </section>
            )
          ) : (
            <section className="explanation panel">
              <span className="eyebrow">ENGIN DULIN FORSENDA</span>
              <h2 style={{ marginTop: 15 }}>
                Raunverulegar sölur.
                <br />
                Skiljanleg niðurstaða.
              </h2>
              <ol>
                <li>
                  Við finnum íbúðir af sömu tegund í sama póstnúmeri sem seldust
                  síðustu 24 mánuði.
                </li>
                <li>
                  Nýlegri sölur og líkari eignir fá meira vægi. Stærð, herbergi
                  og byggingarár ráða samanburðinum.
                </li>
                <li>
                  Verðlíkan sem lært hefur af öllum sölum síðustu fimm ára metur
                  eignina líka, og les fasteignamat hennar og hæð þegar þau eru
                  þekkt.
                </li>
                <li>
                  Þú færð verðbil og sérð hverja sölu sem liggur að baki. Þegar
                  gögnin eru veik segjum við það.
                </li>
              </ol>
              <p className="notice">
                Matið er prófað á sölum sem það sá ekki: helmingur matanna var
                innan um 4,4% frá söluverði. Það þekkir ekki ástand, útsýni eða
                bílastæði umfram það sem fasteignamatið nær.
              </p>
              <Link href="/um-gognin" className="text-button">
                Skoða aðferðafræðina <ArrowUpRight size={15} />
              </Link>
            </section>
          )}
        </div>
      </div>
    </main>
  );
}
