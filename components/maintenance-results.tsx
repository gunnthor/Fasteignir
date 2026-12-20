import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { num } from "@/lib/format";
import {
  levels,
  type Forecast,
  type Level,
  type Project,
} from "@/lib/maintenance";
import css from "./maintenance.module.css";

export const kr = (value: number | null | undefined) =>
  value == null ? "—" : `${num(value)} kr.`;
const months = [
  "jan.",
  "feb.",
  "mar.",
  "apr.",
  "maí",
  "jún.",
  "júl.",
  "ágú.",
  "sep.",
  "okt.",
  "nóv.",
  "des.",
];
const month = (iso: string) =>
  `${months[Number(iso.slice(5)) - 1]} ${iso.slice(0, 4)}`;

function Metric({
  label,
  value,
  detail,
}: {
  label: string;
  value: number;
  detail?: string;
}) {
  return (
    <div>
      <span>{label}</span>
      <strong>{kr(value)}</strong>
      {detail && <small>{detail}</small>}
    </div>
  );
}
function AnnualChart({ annual }: { annual: Forecast["annual"] }) {
  const [year, setYear] = useState(0);
  const [key, setKey] = useState<"cost" | "cumulative">("cost");
  const selected = annual[year];
  const max = Math.max(1, ...annual.map((row) => row[key]));
  return (
    <div className={css.chart}>
      <h3>Kostnaður eftir árum</h3>
      <div className={css.toggle}>
        <button aria-pressed={key === "cost"} onClick={() => setKey("cost")}>
          Á ári
        </button>
        <button
          aria-pressed={key === "cumulative"}
          onClick={() => setKey("cumulative")}
        >
          Uppsafnað
        </button>
      </div>
      <div className={css.bars}>
        {annual.map((a, i) => {
          const description = `${month(a.start)} – ${month(a.end)} · ${kr(a[key])}`;
          return (
            <button
              key={a.start}
              aria-label={description}
              title={description}
              aria-pressed={i === year}
              onClick={() => setYear(i)}
            >
              <span style={{ height: `${(100 * a[key]) / max}%` }} />
            </button>
          );
        })}
      </div>
      <div className={css.axis}>
        <span>{month(annual[0].start)}</span>
        <span>{month(annual[19].end)}</span>
      </div>
      <div aria-live="polite">
        <strong>
          {month(selected.start)} – {month(selected.end)}
        </strong>
        <p>
          {kr(selected.cost)} á árinu · {kr(selected.cumulative)} samtals
        </p>
        <p className="caption">
          {selected.labels.length
            ? selected.labels.join(", ")
            : "Engin verðlögð verk hefjast á tímabilinu."}
        </p>
      </div>
      <p className="caption">
        Veldu súlu til að sjá verk og kostnað á tímabilinu. Verkið telst að
        fullu á upphafsári óháð greiðslutíma.
      </p>
    </div>
  );
}
export function Summary({ plan }: { plan: Forecast }) {
  return (
    <>
      <div className={css.stats} aria-live="polite">
        <Metric
          label="Áætluð viðhaldsskuld í dag"
          value={plan.today}
          detail="Verk sem hefjast í þessum mánuði"
        />
        <Metric label="Næstu 5 ár" value={plan.five} />
        <Metric label="Næstu 10 ár" value={plan.ten} />
        <Metric label="Næstu 20 ár" value={plan.twenty} />
        <Metric
          label="Á ári að meðaltali"
          value={Math.round(plan.twenty / 20)}
        />
      </div>
      <p className="caption">
        Heildarkostnaður með álagi og áætluðum hækkunum, áður en greitt er úr
        sjóði. Núverandi mánuður telst með.
      </p>
      <div className={css.savings}>
        <span>Viðbótarsparnaður á mánuði fyrir húsið</span>
        <strong>{kr(plan.cash.savings)}</strong>
        <small>
          Jöfn mánaðarleg upphæð frá og með þessum mánuði sem nægir fyrir öllum
          aukagreiðslum á réttum tíma. Reiknað án vaxta.
        </small>
      </div>
      <AnnualChart annual={plan.annual} />
    </>
  );
}

type Job = Forecast["jobs"][number];
function lifeLabel(job: Job) {
  if (job.remaining === null) return "Óþekkt ending";
  const range =
    job.earliest !== null || job.latest !== null
      ? ` (${job.earliest ?? "?"}–${job.latest ?? "?"} ár)`
      : "";
  return `${job.remaining} ár eftir${range}`;
}
export function Breakdown({
  plan,
  projects,
  level,
  edit,
}: {
  plan: Forecast;
  projects: Project[];
  level: Level;
  edit: (index: number) => void;
}) {
  return (
    <section className={`panel ${css.panel}`}>
      <h2>Verk og ástand</h2>
      <p className="caption">
        Veldu verk til að breyta því. Litir byggjast á skráðu ástandi, áætluðum
        endingartíma og tímasetningu.
      </p>
      <ul className={css.jobs}>
        {plan.jobs.map((job, i) => {
          const project = projects[i];
          const first = job.events[0];
          return (
            <li key={i}>
              <div>
                <button className="primary-link" onClick={() => edit(i)}>
                  {job.label} · {project.action}
                </button>
                <p className={css.status}>
                  <span data-color={job.color} />
                  {job.reason}
                </p>
                <p className="caption">
                  {lifeLabel(job)}
                  {project.inspection &&
                    ` · Næsta skoðun í ${month(project.inspection)}`}
                  {project.risks && ` · ${project.risks}`}
                </p>
              </div>
              <div>
                <strong>
                  {first
                    ? kr(first.costs[level])
                    : !job.priced
                      ? "Verð vantar"
                      : job.first
                        ? "Utan tímabils"
                        : "Tími óákveðinn"}
                </strong>
                <p>
                  {job.first ? month(job.first) : "Engin dagsetning"}
                  {project.repeat && ` · á ${project.repeat} ára fresti`}
                </p>
                <p className="caption">
                  {project.confidence}
                  {project.source && ` · ${project.source}`}
                  {project.reference && ` · ${month(project.reference)}`}
                </p>
                {job.today !== null && (
                  <p className="caption">
                    Líklegt mat á verðlagi dagsins með álagi · {kr(job.today)}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="caption">
        Fjárhæð við hvert verk miðast við fyrsta skipti sem það er unnið.
        Endurtekningar teljast með í heildarkostnaði.
      </p>
    </section>
  );
}

function GridTable({
  label,
  head,
  children,
}: {
  label: string;
  head: string[];
  children: ReactNode;
}) {
  return (
    <div className={css.table} tabIndex={0} role="region" aria-label={label}>
      <table aria-label={label}>
        <thead>
          <tr>
            {head.map((title) => (
              <th key={title} scope="col">
                {title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
export function Payments({
  plan,
  unit,
  setUnit,
  labels = [],
}: {
  plan: Forecast;
  unit: number;
  setUnit: (id: number) => void;
  labels?: string[];
}) {
  const [index, setIndex] = useState(0);
  const { cash, units } = plan;
  if (!cash.rows.length) return null;
  const selected = cash.rows[Math.min(index, cash.rows.length - 1)];
  return (
    <section className={`panel ${css.panel}`}>
      <h2>Greiðslur og sjóðstreymi</h2>
      <div className={css.stats}>
        <Metric label="Úr viðhaldssjóði" value={cash.used} />
        <Metric label="Viðbótargreiðslur" value={cash.total} />
        <Metric label="Eftir í sjóði við lok greiðslna" value={cash.balance} />
      </div>
      <p className="caption">
        Regluleg framlög leggjast í sjóð í upphafi hvers mánaðar. Það sem til er
        í sjóðnum fer hlutfallslega upp í gjaldfallnar greiðslur þeirra verka
        sem nýta sjóðinn. Viðbótargreiðslur eru umfram föst framlög.
      </p>
      <div className={css.fields}>
        <label>
          Greiðslumánuður
          <select
            value={selected.month}
            onChange={(e) => setIndex(e.target.selectedIndex)}
          >
            {cash.rows.map((r) => (
              <option key={r.month} value={r.month}>
                {month(r.month)} · {kr(r.total)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Íbúð í samanburði
          <select
            value={unit}
            onChange={(e) => setUnit(Number(e.target.value))}
          >
            {units.map((_, i) => (
              <option value={i} key={i}>
                Íbúð {i + 1}
                {labels[i] ? ` · ${labels[i]}` : ""}
              </option>
            ))}
          </select>
        </label>
      </div>
      <GridTable
        label="Kostnaður eftir íbúð"
        head={[
          "Íbúð",
          "Hlutur í kostnaði",
          "Úr sjóði",
          "Viðbót alls",
          `Viðbót í ${month(selected.month)}`,
        ]}
      >
        {units.map((amount, i) => (
          <tr key={i} data-selected={unit === i}>
            <th scope="row">
              {i + 1}
              {labels[i] && <span className="caption"> {labels[i]}</span>}
            </th>
            <td>{kr(amount)}</td>
            <td>{kr(amount - cash.extra[i])}</td>
            <td>{kr(cash.extra[i])}</td>
            <td>{kr(selected.required[i])}</td>
          </tr>
        ))}
        <tr>
          <th scope="row">Alls</th>
          <td>{kr(plan.twenty)}</td>
          <td>{kr(cash.used)}</td>
          <td>{kr(cash.total)}</td>
          <td>{kr(selected.total)}</td>
        </tr>
      </GridTable>
      <details>
        <summary>
          Greiðsluáætlun eftir mánuðum · íbúð {unit + 1}{" "}
          <ChevronDown size={16} />
        </summary>
        <GridTable
          label="Greiðsluáætlun"
          head={[
            "Mánuður",
            "Greitt alls",
            "Úr sjóði",
            "Staða sjóðs",
            "Viðbót alls",
            `Viðbót íbúðar ${unit + 1}`,
          ]}
        >
          {cash.rows.map((r) => (
            <tr key={r.month} data-selected={selected.month === r.month}>
              <th scope="row">{month(r.month)}</th>
              <td>{kr(r.gross)}</td>
              <td>{kr(r.draw)}</td>
              <td>{kr(r.balance)}</td>
              <td>{kr(r.total)}</td>
              <td>{kr(r.required[unit])}</td>
            </tr>
          ))}
        </GridTable>
      </details>
    </section>
  );
}

export type Result =
  { plan: Forecast; error?: never } | { plan?: never; error: string };
export function Comparison({
  results,
  unit,
  level,
  names,
}: {
  results: Result[];
  unit: number;
  level: Level;
  names: string[];
}) {
  if (results.length < 2) return null;
  const metrics: [string, (plan: Forecast) => string][] = [
    ["Fyrsta framkvæmd hvers verks", (p) => kr(p.initial)],
    ["Næstu 10 ár", (p) => kr(p.ten)],
    ["Næstu 20 ár", (p) => kr(p.twenty)],
    ["Verðbil yfir 20 ár", (p) => `${kr(p.low)} – ${kr(p.high)}`],
    [`Hlutur íbúðar ${unit + 1} yfir 20 ár`, (p) => kr(p.units[unit])],
    ["Viðbót íbúðar alls", (p) => kr(p.cash.extra[unit])],
    [
      "Hæsta mánaðargreiðsla umfram framlag",
      (p) => kr(Math.max(0, ...p.cash.rows.map((r) => r.required[unit]))),
    ],
    ["Ófullgerð verk", (p) => num(p.incomplete)],
  ];
  return (
    <section className={`panel ${css.panel}`}>
      <h2>Samanburður leiða</h2>
      <p className="caption">
        {levels[level]} · íbúð {unit + 1}. Umfang og tíðni geta verið ólík. Ef
        verðbil vantar er sama verð notað í öllum tilvikum.
      </p>
      <GridTable label="Samanburður leiða" head={["Kostnaður", ...names]}>
        {metrics.map(([label, show]) => (
          <tr key={label}>
            <th scope="row">{label}</th>
            {results.map(({ plan }, i) => (
              <td key={i}>
                {plan && plan.jobs.some((j) => j.events.length)
                  ? show(plan)
                  : "Vantar gögn"}
              </td>
            ))}
          </tr>
        ))}
        <tr>
          <th scope="row">Umfang innan 20 ára</th>
          {results.map(({ plan }, i) => (
            <td key={i} className={css.scope}>
              {plan?.jobs
                .filter((j) => j.events.length)
                .map((j, k) => (
                  <p key={k}>
                    {j.label} · {j.events.length}×
                  </p>
                ))}
            </td>
          ))}
        </tr>
      </GridTable>
    </section>
  );
}
