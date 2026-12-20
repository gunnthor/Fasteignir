import type { ReactNode } from "react";
import {
  MAX_UNITS,
  allocations,
  componentGroups,
  conditions,
  type Building,
  type Project,
} from "@/lib/maintenance";
import type { Assumption } from "@/lib/maintenance-assumptions";
import {
  areaShares,
  indexPair,
  type PlannerRegister,
} from "@/lib/maintenance-plans";
import { numberIS } from "@/lib/format";
import css from "./maintenance.module.css";

export type PlannerData = {
  assumptions: Assumption[];
  register: PlannerRegister | null;
  index: [string, number][];
};

type Edit<T> = (fields: Partial<T>) => void;
type Mode = "text" | "numeric" | "decimal" | "month";

function field(
  label: string,
  value: string,
  update: (value: string) => void,
  mode: Mode = "numeric",
  placeholder?: string,
) {
  return (
    <label>
      {label}
      <input
        value={value}
        autoComplete="off"
        type={mode === "month" ? "month" : "text"}
        inputMode={mode === "month" ? undefined : mode}
        maxLength={mode === "text" ? 140 : 24}
        placeholder={placeholder}
        onChange={(e) => update(e.target.value)}
      />
    </label>
  );
}
function select<K extends string>(
  label: string,
  value: K,
  options: Record<K, string>,
  update: (key: K) => void,
) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => update(e.target.value as K)}>
        {Object.keys(options).map((k) => (
          <option key={k} value={k}>
            {options[k as K]}
          </option>
        ))}
      </select>
    </label>
  );
}

function choice(
  label: string,
  value: string,
  options: string[],
  update: (key: string) => void,
) {
  return select(
    label,
    value,
    Object.fromEntries(options.map((s) => [s, s])),
    update,
  );
}

function RegisterUnits({
  register,
  apply,
}: {
  register: PlannerRegister;
  apply: (units: string, owned: string[], labels: string[]) => void;
}) {
  const units = register.units;
  if (units.length < 2) return null;
  const shares = areaShares(units.map((u) => u.area ?? 0));
  const total = units.reduce((t, u) => t + (u.area ?? 0), 0);
  return (
    <details className={css.register}>
      <summary>
        Í kaupskrá HMS eru {units.length} eignir skráðar í sama matshluta
      </summary>
      <ul>
        {units.map((u, i) => (
          <li key={u.fastnum}>
            {u.label} · {u.area ? `${numberIS(u.area, 1)} m²` : "stærð óþekkt"}
            {shares ? ` · ${shares[i]}%` : ""}
          </li>
        ))}
      </ul>
      <p className="caption">
        Aðeins eignir sem hafa selst frá 2006 eru í kaupskrá, svo listinn getur
        verið ófullkominn. Hlutföllin eru reiknuð út frá skráðri stærð (
        {numberIS(total, 1)} m² alls) og eru ekki lögformleg eignarhlutföll. Þau
        eru í eignaskiptayfirlýsingu hússins.
      </p>
      <button
        type="button"
        className="secondary-button"
        onClick={() =>
          apply(
            String(units.length),
            shares ?? [],
            units.map((u) => u.label),
          )
        }
      >
        Nota {units.length} íbúðir
        {shares ? " og hlutföll eftir stærð" : ""}
      </button>
    </details>
  );
}

export function BuildingFields({
  building,
  change,
  register,
  setLabels,
}: {
  building: Building;
  change: Edit<Building>;
  register?: PlannerRegister | null;
  setLabels?: (labels: string[]) => void;
}) {
  return (
    <section className={`panel ${css.panel}`}>
      <h2>Húsið og sjóðurinn</h2>
      {register && (
        <RegisterUnits
          register={register}
          apply={(units, owned, labels) => {
            change({ units, ...(owned.length ? { owned } : {}) });
            setLabels?.(labels);
          }}
        />
      )}
      <div className={css.row}>
        {field("Fjöldi íbúða", building.units, (units) => change({ units }))}
        {field("Viðhaldssjóður (kr.)", building.fund, (fund) =>
          change({ fund }),
        )}
        {field("Í sjóð á mánuði (kr.)", building.monthly, (monthly) =>
          change({ monthly }),
        )}
        {field(
          "Ófyrirséð (%)",
          building.reserve,
          (reserve) => change({ reserve }),
          "decimal",
        )}
        {field(
          "Árleg hækkun (%)",
          building.growth,
          (growth) => change({ growth }),
          "decimal",
        )}
      </div>
      <p className="caption">
        Skráðu sameiginlegar fjárhæðir fyrir allt húsið. Hækkanir og álag vegna
        ófyrirséðra útgjalda eiga við um allar leiðir. Notaðu heilar krónur og
        kommu í tugabrotum.
      </p>
    </section>
  );
}

function ShareFields({
  building,
  changeBuilding,
  p,
  change,
  labels,
}: {
  building: Building;
  changeBuilding: Edit<Building>;
  p: Project;
  change: Edit<Project>;
  labels: string[];
}) {
  const name = (i: number) => (labels[i] ? ` · ${labels[i]}` : "");
  const count = Number(building.units);
  const mode = p.allocation;
  const units = Array.from(
    {
      length:
        count >= 1 && count <= MAX_UNITS && Number.isInteger(count) ? count : 0,
    },
    (_, i) => i + 1,
  );
  return (
    <>
      {select("Skipting kostnaðar", mode, allocations, (allocation) =>
        change({
          allocation,
          useFund:
            allocation === "owned" ||
            allocation === "common" ||
            allocation === "equal",
        }),
      )}
      {mode === "individual" ? (
        field("Númer íbúðar", p.individual, (individual) =>
          change({ individual }),
        )
      ) : (
        <label className={css.check}>
          <input
            type="checkbox"
            checked={p.useFund}
            onChange={(e) => change({ useFund: e.target.checked })}
          />
          Greiða úr sjóði ef hægt er
        </label>
      )}
      {mode === "selected" ? (
        <div className={css.shares}>
          {units.map((n, i) => (
            <label key={n} className={css.check}>
              <input
                type="checkbox"
                checked={!!p.selected[i]}
                onChange={(e) => {
                  const selected = p.selected.slice();
                  selected[i] = e.target.checked;
                  change({ selected });
                }}
              />{" "}
              Íbúð {n}
              {name(i)}
            </label>
          ))}
        </div>
      ) : mode === "owned" || mode === "common" || mode === "custom" ? (
        <>
          <p className="caption">
            {mode === "custom"
              ? "Hlutföll eiga eingöngu við um þetta verk."
              : "Hlutföll eiga við um öll verk með sömu skiptingu í öllum leiðum."}{" "}
            Samtalan þarf að vera 100%. Nota má allt að fjóra aukastafi.
          </p>
          <div className={css.shares}>
            {units.map((n, i) => {
              const values = mode === "custom" ? p.custom : building[mode];
              return (
                <div key={n}>
                  {labels[i] && <span className="caption">{labels[i]}</span>}
                  {field(
                    `Íbúð ${n} (%)`,
                    values[i] ?? "",
                    (value) => {
                      const next = values.slice();
                      next[i] = value;
                      if (mode === "custom") change({ custom: next });
                      else changeBuilding({ [mode]: next });
                    },
                    "decimal",
                  )}
                </div>
              );
            })}
          </div>
        </>
      ) : null}
    </>
  );
}

function Hint({
  children,
  action,
  onClick,
}: {
  children: ReactNode;
  action: string;
  onClick: () => void;
}) {
  return (
    <p className={css.hint}>
      <span>{children}</span>
      <button type="button" className={css.link} onClick={onClick}>
        {action}
      </button>
    </p>
  );
}

export function WorkFields({
  building,
  changeBuilding,
  p,
  change,
  data,
  labels = [],
}: {
  building: Building;
  changeBuilding: Edit<Building>;
  p: Project;
  change: Edit<Project>;
  data?: PlannerData;
  labels?: string[];
}) {
  const life = data?.assumptions.find((a) => a.component === p.component);
  const known = data?.register?.years.find((y) => y.component === p.component);
  const built = data?.register?.builtYear ?? null;
  const index = data ? indexPair(data.index, p.reference) : null;
  return (
    <div className={css.form}>
      <div className={css.fields}>
        <label>
          Byggingarhluti
          <select
            value={p.component}
            onChange={(e) => change({ component: e.target.value })}
          >
            <option value="">Veldu verkþátt</option>
            {Object.entries(componentGroups).map(([name, items]) => (
              <optgroup label={name} key={name}>
                {items.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        {choice(
          "Tegund verks",
          p.action,
          ["Viðgerð", "Endurnýjun", "Skoðun", "Annað"],
          (action) => change({ action }),
        )}
      </div>
      {field(
        "Lýsing og umfang",
        p.scope,
        (scope) => change({ scope }),
        "text",
        "T.d. suðurhlið, allt verkið",
      )}
      <div className={css.fields}>
        {field(
          "Einingarverð (kr.)",
          p.expected,
          (expected) => change({ expected }),
          "numeric",
          "Óþekkt",
        )}
        {choice(
          "Eining",
          p.unit,
          ["verk", "m²", "m", "m³", "stk.", "klst."],
          (unit) => change({ unit }),
        )}
        {field(
          "Magn",
          p.quantity,
          (quantity) => change({ quantity }),
          "decimal",
        )}
        {field("Greiðslutími í mánuðum", p.months, (months) =>
          change({ months }),
        )}
        {!p.auto &&
          field("Upphaf verks", p.start, (start) => change({ start }), "month")}
        {field(
          "Endurtekið á hve margra ára fresti?",
          p.repeat,
          (repeat) => change({ repeat }),
          "numeric",
          "Einu sinni",
        )}
      </div>
      <p className="caption">
        Fyrir heildartilboð skaltu velja eitt verk og slá inn heildarverðið með
        VSK. Greiðslur hefjast sama mánuð og verkið.
      </p>
      <details>
        <summary>Tilboð, verðbil og verðleiðrétting</summary>
        <div className={css.fields}>
          {field(
            "Heimild eða verktaki",
            p.source,
            (source) => change({ source }),
            "text",
          )}
          {field(
            "Verð miðað við",
            p.reference,
            (reference) => change({ reference }),
            "month",
          )}
          {choice(
            "Vissa um kostnað",
            p.confidence,
            ["Óvíst", "Gróft mat", "Kostnaðaráætlun", "Tilboð liggur fyrir"],
            (confidence) => change({ confidence }),
          )}
          {field(
            "VSK sem bætist við (%)",
            p.vat,
            (vat) => change({ vat }),
            "decimal",
            "Innifalinn",
          )}
          {field(
            "Lágt einingarverð (kr.)",
            p.low,
            (low) => change({ low }),
            "numeric",
            "Sama og líklegt verð",
          )}
          {field(
            "Hátt einingarverð (kr.)",
            p.high,
            (high) => change({ high }),
            "numeric",
            "Sama og líklegt verð",
          )}
          {field(
            "Vísitala á verðdegi",
            p.fromIndex,
            (fromIndex) => change({ fromIndex }),
            "decimal",
          )}
          {field(
            "Vísitala í dag",
            p.toIndex,
            (toIndex) => change({ toIndex }),
            "decimal",
          )}
        </div>
        <p className="caption">
          Til að færa eldra verð til dagsins í dag skaltu nota tvö gildi úr sömu
          röð í{" "}
          <a
            className="primary-link"
            target="_blank"
            rel="noreferrer"
            href="https://px.hagstofa.is/pxis/pxweb/is/Efnahagur/Efnahagur__visitolur__2_byggingarvisitala__byggingarvisitala/VIS13000.px/"
          >
            byggingarvísitölu Hagstofunnar
          </a>
          . Hún mælir verð aðfanga við nýbyggingu. Viðgerðir geta þróast á annan
          veg.
        </p>
        {index && (index.from !== p.fromIndex || index.to !== p.toIndex) && (
          <Hint
            action="Nota þessi gildi"
            onClick={() => change({ fromIndex: index.from, toIndex: index.to })}
          >
            Byggingarvísitala: {index.from} í verðmánuði, {index.to} í{" "}
            {index.latestMonth} (Hagstofa Íslands).
          </Hint>
        )}
      </details>
      <details>
        <summary>Ástand, ending og skoðun</summary>
        {life && (
          <Hint
            action="Nota viðmið"
            onClick={() =>
              change({
                minimum: String(life.min),
                typical: String(life.typical),
                maximum: String(life.max),
              })
            }
          >
            Viðmið um endingu: {life.min}–{life.max} ár, dæmigert {life.typical}{" "}
            ár.{" "}
            {life.basis === "verified"
              ? `Heimild: ${life.source}.`
              : `${life.source}.`}
            {life.note ? ` ${life.note}.` : ""}
          </Hint>
        )}
        {known && String(known.year) !== p.replaced && (
          <Hint
            action="Nota ártal"
            onClick={() => change({ replaced: String(known.year) })}
          >
            Endurnýjað {known.year} samkvæmt {known.source}
            {known.verified ? " (staðfest)" : " (óstaðfest)"}.
          </Hint>
        )}
        {built && !p.installed && (
          <Hint
            action="Nota byggingarár"
            onClick={() => change({ installed: String(built) })}
          >
            Byggingarár {built} samkvæmt kaupskrá HMS. Notaðu það aðeins ef
            hlutinn er upprunalegur.
          </Hint>
        )}
        <div className={css.fields}>
          {select("Ástand", p.condition, conditions, (condition) =>
            change({ condition }),
          )}
          {field(
            "Næsta ráðlagða skoðun",
            p.inspection,
            (inspection) => change({ inspection }),
            "month",
          )}
          {field("Uppsetningarár", p.installed, (installed) =>
            change({ installed }),
          )}
          {field("Síðasta viðhaldsár", p.repaired, (repaired) =>
            change({ repaired }),
          )}
          {field("Síðast endurnýjað", p.replaced, (replaced) =>
            change({ replaced }),
          )}
          {field("Dæmigerð ending (ár)", p.typical, (typical) =>
            change({ typical }),
          )}
          {field("Minnsta ending (ár)", p.minimum, (minimum) =>
            change({ minimum }),
          )}
          {field("Mesta ending (ár)", p.maximum, (maximum) =>
            change({ maximum }),
          )}
        </div>
        <label className={css.check}>
          <input
            type="checkbox"
            checked={p.auto}
            onChange={(e) => change({ auto: e.target.checked })}
          />
          Tímasetja fyrsta verk eftir dæmigerðri endingu
        </label>
        <p className="caption">
          Miðað er við uppsetningu eða síðustu endurnýjun. Ef endingartími er
          liðinn fer verkið í núverandi mánuð. Aldur einn og sér staðfestir ekki
          skemmdir.
        </p>
        <div className={css.form}>
          {field(
            "Efni, lega og áhættuþættir",
            p.risks,
            (risks) => change({ risks }),
            "text",
            "T.d. sjávarselta, slagregn eða raki",
          )}
        </div>
        <p className="caption">
          Hafðu vindálag, frostsveiflur, aldur, efnisval og ástand steypu í
          huga. Fáðu faglegt álit ef ástand er óljóst.
        </p>
      </details>
      <ShareFields
        building={building}
        changeBuilding={changeBuilding}
        p={p}
        change={change}
        labels={labels}
      />
    </div>
  );
}
