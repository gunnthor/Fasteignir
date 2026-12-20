import type { PublicListing } from "@/lib/listing-api";
import { isListed, STATUS_LABEL } from "@/lib/listing-types";
import { prices, type ConfirmedSale } from "@/lib/listing-history";
import { COMPONENT, ACTION, STAGE, SCOPE, type Renovation } from "@/lib/listing-renovations";
import { date, num, percent } from "@/lib/format";
import styles from "./listing-history.module.css";

const isk = (n: number) => `${num(n)} kr.`;
const difference = (delta: number, pct: number) => `${delta > 0 ? "+" : ""}${isk(delta)} (${percent(pct)})`;
const year = (r: Renovation) => r.from === null ? "Ár óþekkt" :
  `${r.estimated ? "Um " : ""}${r.from}${r.to !== r.from ? "–" + r.to : ""}`;

export function ListingHistory({ listing: l, sale }: {listing: PublicListing; sale?: ConfirmedSale | null}) {
  const log = l.statusHistory ?? [], history = prices(l.priceHistory);
  const events: {at:string; label:string; value?:string}[] = [];
  if (l.publishedAt) events.push({at:l.publishedAt, label:"Birt samkvæmt auglýsanda"});
  events.push({at:l.firstSeen, label:"Fyrst séð í vöktun"});
  for (const [i, point] of log.entries()) {
    const {at, status} = point;
    if (i === 0 && at === l.firstSeen && status === "active") continue;
    const returned = i > 0 && !isListed(log[i-1]) && isListed(point);
    events.push({at, label: returned ? `Birtist aftur · ${STATUS_LABEL[status]}` : STATUS_LABEL[status]});
  }
  for (const {at, price, delta, percent: pct} of history.movements) {
    events.push({at,
      label:delta === null ? "Fyrsta þekkta verð" : delta < 0 ? "Verðlækkun" : "Verðhækkun",
      value:isk(price) + (delta !== null && pct !== null ? ` · ${difference(delta, pct)}` : "")});
  }
  if (sale) {
    events.push({at: sale.date, label:"Kaupsamningur samkvæmt HMS", value:isk(sale.price)});
    events.push({at: sale.registered, label:"Kaupsamningi þinglýst"});
  }
  events.sort((a,b) => a.at.localeCompare(b.at));
  const claims = [...(l.renovations ?? [])].sort((a,b) => (a.from ?? Infinity) - (b.from ?? Infinity));
  return <>
    <section className="ls-context" aria-label="Verðsaga auglýsingar">
      <h3>Verðsaga auglýsingar</h3>
      <p className="micro">Vöktun hefst þegar auglýsing sést fyrst. Tíminn í sölu miðast við skráðar athuganir, án þekktra hléa.</p>
      <dl className="ls-facts">
        <div><dt>Dagar í sölu</dt><dd>{num(l.observedDays)}</dd></div>
        <div><dt>Verðlækkanir</dt><dd>{history.first ? history.reductions : "—"}</dd></div>
        {history.reductions > 0 && <div><dt>Samtals lækkað um</dt><dd>{isk(history.totalCuts)}</dd></div>}
        {history.delta !== null && history.percent !== null && history.movements.length > 1 && <div>
          <dt>Breyting frá fyrsta þekkta verði</dt><dd>{difference(history.delta, history.percent)}</dd>
        </div>}
        {sale?.vsFirst && <div><dt>Kaupverð miðað við fyrsta þekkta verð</dt><dd>{difference(sale.vsFirst.delta, sale.vsFirst.percent)}</dd></div>}
        {sale?.vsLast && <div><dt>Kaupverð miðað við síðasta ásett verð</dt><dd>{difference(sale.vsLast.delta, sale.vsLast.percent)}</dd></div>}
      </dl>
      <ol className={styles.timeline}>
        {events.map(({at,label,value},i) => <li key={i}>
          <time dateTime={at}>{date(at)}</time>
          <strong>{label}</strong>
          {value && <span>{value}</span>}
        </li>)}
      </ol>
      {!sale && !isListed(l) && <p className="micro">Enginn staðfestur kaupsamningur hefur verið tengdur við auglýsinguna. Þótt auglýsing hverfi er óvíst hvort eignin hafi selst.</p>}
    </section>
    <section className="ls-context" aria-label="Framkvæmdasaga">
      <h3>Framkvæmdasaga</h3>
      {!claims.length ? <p className="micro">Upplýsingar vantar. Framkvæmdir gætu hafa átt sér stað.</p>
        : <>
          <p className="micro">Upplýsingar úr auglýsingunni og yfirferð hennar. Sjálfvirk greining getur verið röng. Vissa lýsir túlkun textans en segir ekkert um ástand eignarinnar.</p>
          <ol className={styles.timeline}>
            {claims.map((r,i) => <li key={i}>
              <strong>{year(r)} · {COMPONENT[r.component]}</strong>
              <span>{STAGE[r.stage]} · {ACTION[r.action]}{r.extent === "partial" ? " að hluta" : r.extent === "full" ? " að fullu" : ""} · {SCOPE[r.scope]}</span>
              <span className="micro">{r.verified ? "Yfirfarið" : `Sjálfvirk greining · ${r.confidence === "high" ? "mikil" : r.confidence === "medium" ? "miðlungs" : "lítil"} vissa`} · fyrst skráð {date(r.discoveredAt)}</span>
            </li>)}
          </ol>
        </>}
    </section>
  </>;
}
