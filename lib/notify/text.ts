// Icelandic notification texts. Pure.
import { numberIS } from "../format";
import { ACTION, COMPONENT, SCOPE } from "../listing-renovations";

const kr = (n: number | null | undefined) =>
  n == null ? "óuppgefið verð" : `${numberIS(n)} kr.`;

export type ListingEventInput = {
  event: string;
  address: string;
  from?: number | null;
  to?: number | null;
  price?: number | null;
  soldPrice?: number | null;
};

export function listingText(
  e: ListingEventInput,
): { kind: string; title: string; body: string } | null {
  switch (e.event) {
    case "listed":
      return {
        kind: "listed",
        title: `Ný auglýsing: ${e.address}`,
        body: `Ásett verð ${kr(e.price)}.`,
      };
    case "price_reduced":
    case "price_increased": {
      const pct = e.from && e.to ? ((e.to - e.from) / e.from) * 100 : null;
      const word = e.event === "price_reduced" ? "lækkaði" : "hækkaði";
      return {
        kind: "price_changed",
        title: `${e.event === "price_reduced" ? "Verðlækkun" : "Verðhækkun"}: ${e.address}`,
        body: `Ásett verð ${word} úr ${kr(e.from)} í ${kr(e.to)}${pct !== null ? ` (${pct > 0 ? "+" : "−"}${numberIS(Math.abs(pct), 1)}%)` : ""}.`,
      };
    }
    case "removed":
      return {
        kind: "removed",
        title: `Ekki lengur auglýst: ${e.address}`,
        body: "Auglýsingin hefur ekki sést í nokkrar sóknir. Það þýðir ekki að eignin sé seld.",
      };
    case "relisted":
      return {
        kind: "relisted",
        title: `Aftur á sölu: ${e.address}`,
        body: `Auglýst aftur, ásett verð ${kr(e.price)}.`,
      };
    case "sold_reported":
      return {
        kind: "sold_reported",
        title: `Seld skv. auglýsanda: ${e.address}`,
        body: "Auglýsandinn merkir eignina selda. Staðfesting kemur með þinglýstum kaupsamningi.",
      };
    case "sold_confirmed":
      return {
        kind: "sold_confirmed",
        title: `Sala staðfest: ${e.address}`,
        body: `Þinglýstur kaupsamningur í kaupskrá HMS, kaupverð ${kr(e.soldPrice)}.`,
      };
    default:
      return null;
  }
}

// Meaningful change of the comparable-sales estimate (§9), against the value
// the user was last told about or the one when they started watching.
export function valuationText(
  address: string,
  from: number,
  to: number,
  valuedOn: string,
) {
  const pct = ((to - from) / from) * 100;
  return {
    kind: "valuation_changed",
    title: `${to > from ? "Verðmat hækkaði" : "Verðmat lækkaði"}: ${address}`,
    body: `Áætlað markaðsverð ${to > from ? "hækkaði" : "lækkaði"} úr ${kr(from)} í ${kr(to)} (${pct > 0 ? "+" : "−"}${numberIS(Math.abs(pct), 1)}%) í mati ${icelandicDate(valuedOn)}. Samanburðarmat úr þinglýstum sölum, ekki löggilt verðmat.`,
  };
}

// "Newly discovered renovation" (§9): a claim found in an advertisement, or
// one an administrator verified.
const RENOVATION_STAGE: Record<string, string> = {
  completed: "lokið",
  underway: "í vinnslu",
  planned: "fyrirhugað",
  required: "sögð nauðsynleg",
};
export function renovationText(r: {
  address: string;
  component: string;
  action: string;
  scope: string;
  stage: string;
  year: number | null;
  sourceKind: string;
}) {
  const what = `${(COMPONENT as Record<string, string>)[r.component] ?? r.component}: ${(ACTION as Record<string, string>)[r.action] ?? r.action}`;
  const where = (SCOPE as Record<string, string>)[r.scope] ?? r.scope;
  return {
    kind: "renovation_found",
    title: `Framkvæmd skráð: ${r.address}`,
    body: `${what} (${where}), ${RENOVATION_STAGE[r.stage] ?? r.stage}${r.year ? ` ${r.year}` : ""}. ${r.sourceKind === "listing" ? "Úr söluauglýsingu; óstaðfest." : "Staðfest af kerfisstjóra."}`,
  };
}

export function saleText(
  address: string,
  price: number | null,
  contractDate: string,
  units: number,
) {
  return {
    kind: "registered_sale",
    title: `Skráð sala: ${address}`,
    body:
      units > 1
        ? `Kaupsamningur dags. ${icelandicDate(contractDate)} um ${units} eignir, heildarverð ${kr(price)}.`
        : `Kaupsamningur dags. ${icelandicDate(contractDate)}, kaupverð ${kr(price)}.`,
  };
}

const MONTHS = [
  "janúar",
  "febrúar",
  "mars",
  "apríl",
  "maí",
  "júní",
  "júlí",
  "ágúst",
  "september",
  "október",
  "nóvember",
  "desember",
];
export function icelandicDate(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${d}. ${MONTHS[m - 1]} ${y}`;
}
