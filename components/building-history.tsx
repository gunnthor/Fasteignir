// "Saga hússins" on the property page: a timeline from Fasteign's own
// sources, with registered prices also in today's money (CPI), and search
// links to Tímarit.is. Server component; works without a database (then
// only the registered contracts, construction year and one search link).
import { BuildingTimeline } from "@/components/building-timeline";
import {
  archiveSearches,
  buildTimeline,
  latestMonth,
  monthName,
} from "@/lib/building-history";
import type { PropertyHistory } from "@/lib/history";
import { cpiIndex } from "@/lib/index-series";
import { addressNames, type PropertyRecord } from "@/lib/property-db";

export async function BuildingHistory({
  history,
  record,
}: {
  history: PropertyHistory;
  record: PropertyRecord | null;
}) {
  const [cpi, names] = await Promise.all([
    cpiIndex(),
    addressNames(history.propertyId),
  ]);
  const events = buildTimeline(history, record, cpi);
  const month = latestMonth(cpi);
  const searches = archiveSearches(names.length ? names : [history.address]);
  return (
    <section aria-labelledby="building-history-title">
      <h2 className="history-heading" id="building-history-title">
        Saga hússins <small>úr kaupskrá, auglýsingum og eldri heimildum</small>
      </h2>
      <BuildingTimeline
        events={events}
        realMonth={month ? monthName(month) : null}
      />
      <p className="micro">
        {month
          ? `Verð á núvirði er nafnverð fært með vísitölu neysluverðs (Hagstofa Íslands) til verðlags í ${monthName(month)}. Það segir til um kaupmátt, ekki markaðsverð eignarinnar í dag.`
          : "Verð eru nafnverð á hverjum tíma."}
      </p>
      <h3 className="history-subheading">Leita í eldri heimildum</h3>
      <p className="micro">
        Tímarit.is (Landsbókasafn Íslands) geymir dagblöð og tímarit, m.a. eldri
        fasteignaauglýsingar. Fasteign sækir ekkert þaðan sjálfkrafa; tenglarnir
        opna leit á vef safnsins. Niðurstöður geta átt við önnur hús með sama
        heiti, götuheiti hafa breyst og ljóslestur (OCR) er oft ónákvæmur.
      </p>
      <ul className="archive-links">
        {searches.map((s) => (
          <li key={s.href}>
            <a href={s.href} rel="noopener noreferrer" target="_blank">
              Leita að „{s.label}“ á Tímarit.is
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
