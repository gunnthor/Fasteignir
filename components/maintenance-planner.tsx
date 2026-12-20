"use client";

import { useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Copy, Plus, Save, Trash2 } from "lucide-react";
import { savePlanAction } from "@/app/vidhald/actions";
import {
  MAX_PROJECTS,
  forecast,
  levels,
  newBuilding,
  newProject,
  type Level,
  type Project,
  type Scenario,
} from "@/lib/maintenance";
import { PLAN_VERSION, type PlanInputs } from "@/lib/maintenance-plans";
import {
  BuildingFields,
  WorkFields,
  type PlannerData,
} from "./maintenance-inputs";
import {
  Breakdown,
  Comparison,
  Payments,
  Summary,
  type Result,
} from "./maintenance-results";
import css from "./maintenance.module.css";

const letters = ["A", "B", "C"];
const blank = (now: string) => ({ ...newProject(), start: now });

function SavePanel({
  plan,
  fastnum,
  canSave,
  signInHref,
  inputs,
}: {
  plan: { id: number; name: string } | null;
  fastnum: string | null;
  canSave: boolean;
  signInHref: string;
  inputs: () => PlanInputs;
}) {
  const router = useRouter();
  const [name, setName] = useState(plan?.name ?? "");
  const [message, setMessage] = useState<{ ok?: string; error?: string }>({});
  const [pending, start] = useTransition();
  if (!canSave)
    return (
      <p className={`caption ${css.save}`}>
        <Link className="primary-link" href={signInHref}>
          Skráðu þig inn
        </Link>{" "}
        til að vista áætlanir á aðganginum þínum.
      </p>
    );
  function save(asNew: boolean) {
    start(async () => {
      const result = await savePlanAction({
        planId: asNew ? null : (plan?.id ?? null),
        name,
        fastnum,
        inputs: JSON.stringify(inputs()),
      });
      if ("error" in result) return setMessage({ error: result.error });
      setMessage({ ok: "Áætlun vistuð." });
      if (result.planId !== plan?.id)
        router.replace(`/vidhald?plan=${result.planId}`, { scroll: false });
    });
  }
  return (
    <form
      className={css.save}
      onSubmit={(e) => {
        e.preventDefault();
        save(false);
      }}
    >
      <label>
        Heiti áætlunar
        <input
          value={name}
          maxLength={80}
          autoComplete="off"
          placeholder="T.d. Húsfélagið, tilboð 2027"
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <button className="primary-button" type="submit" disabled={pending}>
        <Save size={16} /> {plan ? "Vista breytingar" : "Vista áætlun"}
      </button>
      {plan && (
        <button
          className="secondary-button"
          type="button"
          disabled={pending}
          onClick={() => save(true)}
        >
          Vista sem nýja
        </button>
      )}
      {message.error && (
        <p className="notice error-text" role="alert">
          {message.error}
        </p>
      )}
      {message.ok && !pending && (
        <p className="caption" role="status">
          {message.ok}
        </p>
      )}
    </form>
  );
}

export function MaintenancePlanner({
  now,
  initial = null,
  saved = null,
  fastnum = null,
  canSave = false,
  signInHref = "/innskraning?next=/vidhald",
  assumptions = [],
  register = null,
  index = [],
}: {
  now: string;
  initial?: PlanInputs | null;
  saved?: { id: number; name: string } | null;
  fastnum?: string | null;
  canSave?: boolean;
  signInHref?: string;
} & Partial<PlannerData>) {
  const data: PlannerData = { assumptions, register, index };
  const [building, setBuilding] = useState(
    () => initial?.building ?? newBuilding(),
  );
  const [labels, setLabels] = useState<string[]>(() => initial?.labels ?? []);
  const [scenarios, setScenarios] = useState<Scenario[]>(
    () => initial?.scenarios ?? [{ name: "", projects: [blank(now)] }],
  );
  const [active, setActive] = useState(0);
  const [selected, setSelected] = useState(0);
  const [level, setLevel] = useState<Level>("expected");
  const [unit, setUnit] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const scenario = scenarios[active];
  const projects = scenario.projects;
  const current = projects[selected];
  const results = useMemo(
    () =>
      scenarios.map(({ projects }): Result => {
        try {
          const empty =
            projects.length === 1 &&
            !projects[0].component &&
            !projects[0].expected;
          return {
            plan: forecast(building, empty ? [] : projects, now, level),
          };
        } catch (e) {
          return { error: (e as Error).message };
        }
      }),
    [building, scenarios, now, level],
  );
  const { plan, error } = results[active];
  const hasCosts = plan?.jobs.some((j) => j.events.length);
  const focusUnit = unit < Number(building.units) ? unit : 0;

  function update(changes: Partial<Scenario>) {
    setScenarios(
      scenarios.map((s, i) => (i === active ? { ...s, ...changes } : s)),
    );
  }
  function edit(changes: Partial<Project>) {
    update({
      projects: projects.map((p, i) =>
        i === selected ? { ...p, ...changes } : p,
      ),
    });
  }
  function add() {
    update({ projects: [...projects, blank(now)] });
    setSelected(projects.length);
    heading.current?.focus();
  }
  function remove() {
    if (!window.confirm("Viltu fjarlægja þetta verk úr áætluninni?")) return;
    const remaining = projects.filter((_, i) => i !== selected);
    update({ projects: remaining.length ? remaining : [blank(now)] });
    setSelected(Math.max(0, selected - 1));
    heading.current?.focus();
  }
  function copy() {
    // All updates replace the edited project and any affected arrays.
    setScenarios([...scenarios, { projects, name: "" }]);
    setActive(scenarios.length);
    setSelected(0);
  }
  return (
    <div className={css.planner}>
      <SavePanel
        plan={saved}
        fastnum={fastnum}
        canSave={canSave}
        signInHref={signInHref}
        inputs={() => ({
          version: PLAN_VERSION,
          building,
          labels: labels.slice(0, Number(building.units) || 0),
          scenarios,
        })}
      />
      <BuildingFields
        building={building}
        change={(changes) => setBuilding({ ...building, ...changes })}
        register={register}
        setLabels={setLabels}
      />
      <div className={css.options}>
        <div className={css.toggle} role="group" aria-label="Veldu leið">
          {scenarios.map((_, i) => (
            <button
              key={i}
              aria-pressed={i === active}
              onClick={() => {
                setActive(i);
                setSelected(0);
              }}
            >
              Leið {letters[i]}
            </button>
          ))}
        </div>
        {scenarios.length < letters.length && (
          <button className="secondary-button" onClick={copy}>
            <Copy size={16} />
            Afrita í leið {letters[scenarios.length]}
          </button>
        )}
        <label className={css.name}>
          Heiti leiðar
          <input
            value={scenario.name}
            maxLength={48}
            autoComplete="off"
            placeholder="T.d. staðbundnar viðgerðir"
            onChange={(e) => update({ name: e.target.value })}
          />
        </label>
      </div>
      <div className={css.columns}>
        <section className={`panel ${css.panel}`}>
          <div className={css.toolbar}>
            <h2 tabIndex={-1} ref={heading}>
              Verk {selected + 1}
            </h2>
            <button className={css.remove} onClick={remove}>
              <Trash2 size={16} />
              Fjarlægja verk
            </button>
          </div>
          {projects.length > 1 && (
            <label>
              Veldu verk
              <select
                value={selected}
                onChange={(e) => setSelected(Number(e.target.value))}
              >
                {projects.map((p, i) => (
                  <option key={i} value={i}>
                    {i + 1}. {p.component || "Nýtt verk"} {p.scope}
                  </option>
                ))}
              </select>
            </label>
          )}
          <WorkFields
            key={`${active}:${selected}`}
            p={current}
            change={edit}
            building={building}
            changeBuilding={(changes) =>
              setBuilding({ ...building, ...changes })
            }
            data={data}
            labels={labels}
          />
          {error && (
            <p className="notice error-text" role="alert">
              {error}
            </p>
          )}
          {projects.length < MAX_PROJECTS && (
            <button
              className={`primary-button ${css.add}`}
              onClick={add}
              disabled={!current.component}
            >
              <Plus size={17} /> Bæta við verki
            </button>
          )}
          <p className="caption">
            Skráðu sameiginlegan kostnað eins og vinnupalla, förgun eða
            verkstjórn aðeins einu sinni. Athugaðu hvað er innifalið í hverju
            tilboði.
          </p>
        </section>
        <section className={`panel ${css.panel}`}>
          <h2>Áætlun · leið {letters[active]}</h2>
          <div className={css.toggle} role="group" aria-label="Verðforsendur">
            {(Object.keys(levels) as Level[]).map((l) => (
              <button
                key={l}
                aria-pressed={l === level}
                onClick={() => setLevel(l)}
              >
                {levels[l]}
              </button>
            ))}
          </div>
          {level !== "expected" && (
            <p className="caption">
              Þar sem verðbil vantar er líklegt verð notað.
            </p>
          )}
          {!!plan?.incomplete && (
            <p className="notice" role="status">
              Verk með óþekkt verð eða tímasetningu eru undanskilin. Fjöldi
              slíkra verka er {plan.incomplete}.
            </p>
          )}
          {plan && hasCosts ? (
            <Summary plan={plan} />
          ) : (
            <div className={css.empty}>
              {error ? (
                <p>Ljúktu við að fylla út forsendur til að sjá niðurstöður.</p>
              ) : plan?.jobs.length && !plan.incomplete ? (
                <p>Öll verk hefjast eftir að 20 ára tímabilinu lýkur.</p>
              ) : (
                <>
                  <h3>Byrjaðu á einu verki</h3>
                  <p>
                    Veldu byggingarhluta og skráðu verð og upphafsmánuð. Þú sérð
                    þá kostnað næstu 5, 10 og 20 ár.
                  </p>
                  <p>
                    Síðan geturðu afritað leiðina og prófað annað tilboð eða
                    breytt tíðni viðhalds.
                  </p>
                </>
              )}
            </div>
          )}
        </section>
      </div>
      {plan && plan.jobs.length > 0 && (
        <Breakdown
          plan={plan}
          projects={projects}
          level={level}
          edit={(index) => {
            setSelected(index);
            heading.current?.focus();
          }}
        />
      )}
      {plan && hasCosts && (
        <Payments
          plan={plan}
          unit={focusUnit}
          setUnit={setUnit}
          labels={labels}
        />
      )}
      <Comparison
        results={results}
        unit={focusUnit}
        level={level}
        names={scenarios.map(
          (s, i) => `Leið ${letters[i]}${s.name ? " · " + s.name : ""}`,
        )}
      />
      <details className={`panel ${css.panel}`}>
        <summary>Hvernig er reiknað?</summary>
        <p>
          Spáin nær yfir 240 mánuði frá og með þessum mánuði. Eingöngu skráð
          verk teljast með. Tímabilin skarast og því á ekki að leggja þau saman.
        </p>
        <p>
          Magn er margfaldað með einingarverði og, ef báðar vísitölur eru
          skráðar, hlutfalli nýrrar vísitölu og eldri. Síðan bætist við skráður
          VSK, álag vegna ófyrirséðra útgjalda og árleg hækkun fyrir hvert heilt
          ár fram að upphafi verks.
        </p>
        <p>
          Verk er aðeins endurtekið ef tíðni er skráð. Áætluð ending stýrir
          aðeins fyrsta skiptinu og eingöngu ef þú velur það. Þá er miðað við
          sama mánuð og nú, á því ári sem áætlaðri endingu lýkur.
        </p>
        <p>
          Hver framkvæmd er námunduð að næstu krónu. Þegar skiptingin gengur
          ekki upp fá stærstu brotin aukakrónu. Greiðslur dreifast eins jafnt og
          unnt er yfir skráðan greiðslutíma, líka þegar lokagreiðsla fellur utan
          spátímans.
        </p>
        <p>
          Forsendur eru þínar. Staðfestu kostnað og umfang með fagaðila og
          skiptingu kostnaðar með húsfélaginu áður en ákvarðanir eru teknar.
        </p>
      </details>
    </div>
  );
}
