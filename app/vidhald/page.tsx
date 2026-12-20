import type { Metadata } from "next";
import Link from "next/link";
import { MaintenancePlanner } from "@/components/maintenance-planner";
import css from "@/components/maintenance.module.css";
import {
  assumptions as loadAssumptions,
  constructionIndex,
  getPlan,
  listPlans,
  registerFacts,
  type PlanSummary,
  type RegisterFacts,
} from "@/lib/app/maintenance";
import { currentUser } from "@/lib/auth/session";
import { databaseConfigured, getPool } from "@/lib/db/pool";
import { date } from "@/lib/format";
import { DEFAULT_ASSUMPTIONS } from "@/lib/maintenance-assumptions";
import { findProperty } from "@/lib/properties";
import { getProperties } from "@/lib/server";
import { deletePlanAction } from "./actions";

export const metadata: Metadata = {
  title: "Viðhaldsskuld og framkvæmdaáætlun",
  description:
    "Berðu saman tilboð, áætlaðu kostnað næstu 20 ár og skiptu greiðslum milli íbúða.",
};

const quiet = <T,>(p: Promise<T>, fallback: T) =>
  p.catch((e) => {
    console.error(
      JSON.stringify({ level: "error", msg: "vidhald", error: String(e) }),
    );
    return fallback;
  });

export default async function MaintenancePage({
  searchParams,
}: {
  searchParams: Promise<{
    fastnum?: string | string[];
    plan?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const user = await currentUser();
  const db = databaseConfigured() ? getPool() : null;
  const planId =
    typeof params.plan === "string" && /^\d{1,12}$/u.test(params.plan)
      ? Number(params.plan)
      : null;
  const saved =
    user && db && planId
      ? await quiet(getPlan(db, user.userId, planId), null)
      : null;
  const requested =
    typeof params.fastnum === "string" && /^\d{7}$/.test(params.fastnum)
      ? params.fastnum
      : null;
  const fastnum = saved?.fastnum ?? requested;
  const [property, facts, assumptions, index, plans] = await Promise.all([
    fastnum
      ? getProperties()
          .then((rows) => findProperty(rows, fastnum))
          .catch(() => null)
      : null,
    db && fastnum
      ? quiet(registerFacts(db, fastnum), null)
      : (null as RegisterFacts | null),
    db ? quiet(loadAssumptions(db), DEFAULT_ASSUMPTIONS) : DEFAULT_ASSUMPTIONS,
    db ? quiet(constructionIndex(db), []) : [],
    user && db ? quiet(listPlans(db, user.userId), []) : ([] as PlanSummary[]),
  ]);
  const builtYear = facts?.builtYear ?? property?.built ?? null;
  // Reykjavík uses UTC throughout the year. A shared server date prevents
  // the browser timezone from shifting the first payment month.
  const now = new Date().toISOString().slice(0, 7);
  return (
    <main id="main" className="insight-page">
      <span className="eyebrow">VIÐHALD · 20 ÁRA ÁÆTLUN</span>
      <h1>Hvað kostar viðhaldið?</h1>
      <p className="intro">
        Skráðu verk og tilboð, berðu saman leiðir og sjáðu hvað hver íbúð þarf
        að greiða. Útreikningarnir fara fram í vafranum.{" "}
        {user && db
          ? "Þú getur vistað áætlunina á aðganginum þínum. Aðrir sjá hana ekki."
          : "Til að vista áætlun þarf að skrá sig inn. Annars tapast færslurnar við endurhleðslu."}
      </p>
      {property || facts ? (
        <p className="notice">
          <Link className="primary-link" href={`/eign/${fastnum}`}>
            {property
              ? `${property.address}, ${property.postcode}`
              : (facts?.address ?? "Eign")}{" "}
            · F{fastnum}
          </Link>
          {builtYear ? ` · Byggt ${builtYear} samkvæmt kaupskrá HMS` : ""}
        </p>
      ) : (
        requested && (
          <p className="notice">
            Eign fannst ekki í kaupskrá. Þú getur samt gert áætlun hér.
          </p>
        )
      )}
      {planId && !saved && (
        <p className="notice" role="status">
          {user
            ? "Áætlunin fannst ekki á þínum aðgangi."
            : "Skráðu þig inn til að opna vistaða áætlun."}
        </p>
      )}
      {plans.length > 0 && (
        <details className={`panel ${css.panel} ${css.saved}`}>
          <summary>Vistaðar áætlanir ({plans.length})</summary>
          <ul>
            {plans.map((p) => (
              <li key={p.plan_id}>
                <Link
                  className="primary-link"
                  href={`/vidhald?plan=${p.plan_id}`}
                  aria-current={p.plan_id === saved?.plan_id || undefined}
                >
                  {p.name}
                </Link>
                <span className="caption">
                  {[p.address, `breytt ${date(p.updated_at)}`]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                <form action={deletePlanAction}>
                  <input type="hidden" name="id" value={p.plan_id} />
                  <button className={css.remove} type="submit">
                    Eyða
                  </button>
                </form>
              </li>
            ))}
          </ul>
        </details>
      )}
      <MaintenancePlanner
        key={saved ? `plan-${saved.plan_id}` : (fastnum ?? "standalone")}
        now={now}
        initial={saved?.inputs ?? null}
        saved={saved ? { id: saved.plan_id, name: saved.name } : null}
        fastnum={fastnum}
        canSave={Boolean(user && db)}
        signInHref={`/innskraning?next=${encodeURIComponent(
          fastnum ? `/vidhald?fastnum=${fastnum}` : "/vidhald",
        )}`}
        assumptions={assumptions}
        register={
          facts
            ? {
                builtYear,
                units: facts.units,
                years: facts.years,
              }
            : builtYear
              ? { builtYear, units: [], years: [] }
              : null
        }
        index={index}
      />
    </main>
  );
}
