// Database sections of the property page: advertisement history (asking
// prices, never mixed with registered sale prices), renovation evidence,
// assessment history and following. Server component.
import Link from "next/link";
import { followProperty } from "@/app/minar-eignir/actions";
import { isFollowing } from "@/lib/app/user-data";
import { currentUser } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";
import { date, num, numberIS } from "@/lib/format";
import { ACTION, COMPONENT, SCOPE, STAGE } from "@/lib/listing-renovations";
import type { PropertyRecord } from "@/lib/property-db";

const kr = (n: number | null) =>
  n == null ? "verð ekki gefið" : `${num(n)} kr.`;
const STATUS: Record<string, string> = {
  active: "Í auglýsingu",
  reserved: "Frátekin",
  unavailable: "Sást ekki í síðustu sókn",
  removed: "Ekki lengur auglýst",
  sold_reported: "Seld skv. auglýsanda",
  sold_confirmed: "Sala staðfest í kaupskrá",
};
const EVENT: Record<string, string> = {
  listed: "Auglýst",
  price_reduced: "Verð lækkað",
  price_increased: "Verð hækkað",
  price_hidden: "Verð falið",
  price_shown: "Verð birt",
  removed: "Ekki lengur auglýst",
  relisted: "Auglýst aftur",
  reserved: "Frátekin",
  sold_reported: "Seld skv. auglýsanda",
  sold_confirmed: "Sala staðfest",
};
const ASSESSMENT: Record<string, string> = {
  fasteignamat: "Fasteignamat",
  fasteignamat_fyrirhugad: "Fyrirhugað fasteignamat",
  brunabotamat: "Brunabótamat",
};
const SOURCE_KIND: Record<string, string> = {
  listing: "auglýsing",
  manual: "handskráð",
  permit: "byggingarleyfi",
  inspection: "ástandsskýrsla",
  user: "notandi",
  historical: "heimild",
};
const days = (a: string, b: string) =>
  Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000));
const label = <T extends Record<string, string>>(m: T, k: string) =>
  (m as Record<string, string>)[k] ?? k;

export async function PropertyDbSections({
  fastnum,
  record,
}: {
  fastnum: string;
  record: PropertyRecord;
}) {
  const user = await currentUser();
  const following = user
    ? await isFollowing(getPool(), user.userId, fastnum)
    : false;
  return (
    <>
      <div className="history-actions">
        {user ? (
          following ? (
            <Link className="text-button" href="/minar-eignir">
              Þú fylgist með þessari eign
            </Link>
          ) : (
            <form action={followProperty}>
              <input type="hidden" name="fastnum" value={fastnum} />
              <button className="text-button">Fylgjast með eigninni</button>
            </form>
          )
        ) : (
          <Link
            className="text-button"
            href={`/innskraning?next=/eign/${fastnum}`}
          >
            Skráðu þig inn til að fylgjast með
          </Link>
        )}
      </div>

      <h2 className="history-heading">
        Auglýsingasaga <small>ásett verð, ekki kaupverð</small>
      </h2>
      {!record.listingsCollected ? (
        <p className="micro">
          Söluauglýsingum er ekki safnað enn, svo hér er engin auglýsingasaga.
        </p>
      ) : record.listings.length === 0 ? (
        <p className="micro">
          Engin auglýsing hefur verið tengd þessari eign síðan söfnun hófst
          (desember 2026). Auglýsingar án merkingar íbúðar tengjast aðeins
          húsinu, ekki einstakri íbúð.
        </p>
      ) : (
        <ol className="history-list">
          {record.listings.map((l) => (
            <li
              key={l.listingId}
              className="panel"
              style={{ padding: 16, marginBottom: 12 }}
            >
              <strong>{label(STATUS, l.status)}</strong> · {l.source}
              {l.agency ? ` · ${l.agency}` : ""}
              {l.url && (
                <>
                  {" "}
                  ·{" "}
                  <a href={l.url} rel="noreferrer nofollow" target="_blank">
                    auglýsing
                  </a>
                </>
              )}
              <p className="micro">
                Fyrst séð {date(l.firstSeen)}, síðast {date(l.lastSeen)} (
                {days(l.firstSeen, l.removedAt ?? l.lastSeen)} dagar).
                {l.summary.original !== null && (
                  <>
                    {" "}
                    Upphaflegt verð {kr(l.summary.original)}, núverandi{" "}
                    {kr(l.summary.current)}.
                  </>
                )}
                {l.summary.reductions > 0 && (
                  <>
                    {" "}
                    Lækkað{" "}
                    {l.summary.reductions === 1
                      ? "einu sinni"
                      : `${l.summary.reductions} sinnum`}
                    , samtals {kr(l.summary.reducedBy)}
                    {l.summary.totalChangePct !== null
                      ? ` (${numberIS(l.summary.totalChangePct, 1)}%)`
                      : ""}
                    .
                  </>
                )}
                {l.soldPrice !== null && l.soldDate && (
                  <>
                    {" "}
                    Þinglýst kaupverð {kr(l.soldPrice)} ({date(l.soldDate)}).
                  </>
                )}
              </p>
              <ul className="micro">
                {l.events.map((e, i) => (
                  <li key={i}>
                    {date(e.at)}: {label(EVENT, e.event)}
                    {e.detail && "from" in e.detail && "to" in e.detail
                      ? ` úr ${kr(e.detail.from as number | null)} í ${kr(e.detail.to as number | null)}`
                      : ""}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}

      <h2 className="history-heading">
        Framkvæmdasaga <small>úr auglýsingum og öðrum heimildum</small>
      </h2>
      {record.renovations.length === 0 ? (
        <p className="micro">
          Engar upplýsingar um framkvæmdir hafa fundist. Það þýðir ekki að
          ekkert hafi verið gert.
        </p>
      ) : (
        <ul className="micro">
          {record.renovations.map((r, i) => (
            <li key={i}>
              <strong>{label(COMPONENT, r.component)}</strong>:{" "}
              {label(ACTION, r.action)} ({label(SCOPE, r.scope)}) ·{" "}
              {label(STAGE, r.stage)}
              {r.yearFrom
                ? ` · ${r.yearTo && r.yearTo !== r.yearFrom ? `${r.yearFrom}–${r.yearTo}` : r.yearFrom}${r.estimated ? " (áætlað)" : ""}`
                : ""}
              {" · "}heimild: {label(SOURCE_KIND, r.sourceKind)}
              {r.verification === "verified" ? ", staðfest" : ", óstaðfest"}
            </li>
          ))}
        </ul>
      )}

      {record.assessments.length > 0 && (
        <>
          <h2 className="history-heading">
            Fasteignamat og brunabótamat <small>frá HMS</small>
          </h2>
          <ul className="micro">
            {Object.keys(ASSESSMENT).map((kind) => {
              const rows = record.assessments.filter((a) => a.kind === kind);
              const current = rows.find((a) => a.to === null);
              const previous = rows.filter((a) => a.to !== null).at(-1);
              if (!current) return null;
              // Load dates are ours, not HMS's, so only values are shown.
              return (
                <li key={kind}>
                  {ASSESSMENT[kind]}: {kr(current.value)}
                  {previous ? ` (áður ${kr(previous.value)})` : ""}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}
