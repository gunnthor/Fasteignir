// Private worksheet. Keep original input strings until validation, including
// incomplete edits. Money is whole ISK, percentages in 1/10,000 of a percent.
const PERCENT = 1_000_000;
const SCALE = 1_000;
const MONTHS = 240;
export const MAX_UNITS = 100;
export const MAX_PROJECTS = 50;

export const componentGroups = {
  Þak: [
    "Þakklæðning",
    "Þakvirki",
    "Þakpappi",
    "Þakeinangrun",
    "Þakrennur",
    "Niðurföll",
    "Flasningar",
    "Þakkantar",
    "Reykháfar",
  ],
  "Ytra byrði": [
    "Útveggir úr steinsteypu",
    "Sprungur",
    "Tæring bendistáls",
    "Plötuskil",
    "Steypuviðgerðir",
    "Múrhúð",
    "Málun utanhúss",
    "Utanhússklæðning",
    "Einangrun útveggja",
    "Rakavörn grunna",
    "Dren",
  ],
  "Gluggar og hurðir": [
    "Gluggakarmar",
    "Gler",
    "Gluggaþéttingar",
    "Ísetning glugga",
    "Útihurðir",
    "Svalahurðir",
  ],
  Svalir: [
    "Svalasteypa",
    "Vatnsvörn svala",
    "Svalagólf",
    "Frárennsli svala",
    "Svalahandrið",
  ],
  Lagnir: [
    "Kaldavatnslagnir",
    "Heitavatnslagnir",
    "Skolplagnir",
    "Frárennslislagnir",
    "Hitalagnir",
    "Ofnar",
    "Heimæðar",
  ],
  Rafmagn: ["Raflagnir", "Rafmagnstöflur", "Lýsing í sameign", "Heimtaug"],
  Innanhúss: ["Baðherbergi", "Eldhús", "Gólfefni", "Innihurðir", "Loftræsting"],
  Sameign: [
    "Stigagangur",
    "Lyfta",
    "Sameiginlegur inngangur",
    "Bílgeymsla",
    "Bílastæði",
    "Göngustígar",
    "Mannvirki á lóð",
  ],
  "Annað og verkþættir sem nýtast víðar": [
    "Vinnupallar",
    "Undirbúningur",
    "Verkstjórn",
    "Förgun",
    "Rakamæling",
    "Annað",
  ],
};

export const allocations = {
  equal: "Jafnt á allar íbúðir",
  owned: "Eignarhlutföll",
  common: "Hlutföll í sameign",
  selected: "Jafnt á valdar íbúðir",
  custom: "Sérstök hlutföll",
  individual: "Ein íbúð",
};
export const conditions = {
  unknown: "Ástand óþekkt",
  good: "Í góðu ástandi",
  planned: "Viðhald fyrirhugað",
  inspect: "Þörf á faglegri skoðun",
  confirmed: "Viðhaldsþörf staðfest",
};
export const levels = {
  low: "Lágt mat",
  expected: "Líklegt mat",
  high: "Hátt mat",
};
export type Level = keyof typeof levels;
export type Building = {
  units: string;
  owned: string[];
  common: string[];
  fund: string;
  monthly: string;
  growth: string;
  reserve: string;
};
export function newBuilding(): Building {
  return {
    units: "1",
    owned: [],
    common: [],
    fund: "0",
    monthly: "0",
    growth: "0",
    reserve: "0",
  };
}
export function newProject() {
  return {
    component: "",
    action: "Viðgerð",
    scope: "",
    condition: "unknown" as keyof typeof conditions,
    risks: "",
    inspection: "",
    installed: "",
    repaired: "",
    replaced: "",
    minimum: "",
    typical: "",
    maximum: "",
    repeat: "",
    // Empty schedule uses the end of service life if known.
    start: "",
    auto: false,
    months: "1",
    quantity: "1",
    unit: "verk",
    low: "",
    expected: "",
    high: "",
    vat: "",
    source: "",
    reference: "",
    fromIndex: "",
    toIndex: "",
    confidence: "Óvíst",
    allocation: "equal" as keyof typeof allocations,
    selected: [] as boolean[],
    custom: [] as string[],
    individual: "1",
    useFund: true,
  };
}
export type Project = ReturnType<typeof newProject>;
export type Scenario = { name: string; projects: Project[] };

function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}
function safe(value: number) {
  ensure(
    Number.isSafeInteger(value) && value >= 0,
    "Upphæð er utan leyfilegra marka.",
  );
  return value;
}
const sum = (amounts: number[]) =>
  amounts.reduce((total, n) => safe(total + safe(n)), 0);

function whole(raw: string, field: string, min: number, max: number) {
  const value = Number(raw);
  ensure(
    /^\d+$/.test(raw) &&
      Number.isSafeInteger(value) &&
      value >= min &&
      value <= max,
    `${field} þarf að vera heil tala frá ${min} til ${max}.`,
  );
  return value;
}
export function parseKr(raw: string, field: string) {
  ensure(
    /^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(raw),
    `${field} þarf að vera í heilum krónum.`,
  );
  return safe(Number(raw.replaceAll(".", "")));
}
function scaled(raw: string, field: string, percent = false) {
  const [integer, fraction = ""] = raw.split(",");
  const digits = percent ? 4 : 3;
  ensure(
    /^\d+(,\d+)?$/.test(raw) && fraction.length <= digits,
    `${field} þarf að vera jákvæð tala eða núll. Notaðu kommu og í mesta lagi ${digits} aukastafi.`,
  );
  const value = Number(integer + fraction.padEnd(digits, "0"));
  ensure(!percent || value <= PERCENT, `${field} má ekki fara yfir 100%.`);
  ensure(percent || value > 0, `${field} þarf að vera stærri en núll.`);
  return safe(value);
}

// Hamilton's method. The original order breaks ties reproducibly.
export function allocateKr(total: number, weights: number[]) {
  const divisor = BigInt(sum(weights));
  ensure(divisor > 0n, "Veldu að minnsta kosti eina íbúð.");
  const parts = weights.map((n, i) => {
    const product = BigInt(safe(total)) * BigInt(n);
    return {
      i,
      floor: Number(product / divisor),
      remainder: product % divisor,
    };
  });
  const amounts = parts.map((p) => p.floor);
  const residue = total - sum(amounts);
  parts.sort((a, b) =>
    a.remainder === b.remainder
      ? a.i - b.i
      : a.remainder > b.remainder
        ? -1
        : 1,
  );
  for (let i = 0; i < residue; i++) amounts[parts[i].i]++;
  return amounts;
}

function percentages(values: string[], count: number, field: string) {
  const shares = Array.from({ length: count }, (_, i) =>
    scaled(values[i] ?? "", `${field}, íbúð ${i + 1}`, true),
  );
  ensure(sum(shares) === PERCENT, `${field} þurfa að vera samtals 100%.`);
  return shares;
}
function shares(building: Building, project: Project, count: number) {
  const units = Array.from({ length: count }, (_, i) => i + 1);
  switch (project.allocation) {
    case "owned":
      return percentages(building.owned, count, allocations.owned);
    case "common":
      return percentages(building.common, count, allocations.common);
    case "custom":
      return percentages(project.custom, count, allocations.custom);
    case "selected": {
      const weights = units.map((i) => (project.selected[i - 1] ? 1 : 0));
      ensure(sum(weights) > 0, "Veldu íbúðir sem taka þátt í kostnaði.");
      return weights;
    }
    case "individual": {
      const unit = whole(project.individual, "Númer íbúðar", 1, count);
      return units.map((i) => (i === unit ? 1 : 0));
    }
    case "equal":
      return units.map(() => 1);
  }
}

function monthId(value: string) {
  ensure(/^\d{4}-(0[1-9]|1[0-2])$/.test(value), "Veldu gildan mánuð.");
  return Number(value.slice(0, 4)) * 12 + Number(value.slice(5)) - 1;
}
function monthLabel(id: number) {
  return (
    String(Math.floor(id / 12)) + "-" + String((id % 12) + 1).padStart(2, "0")
  );
}

function life(project: Project, year: number) {
  const historic = (value: string) =>
    value ? whole(value, "Ártal", 1000, year) : null;
  const duration = (value: string) =>
    value ? whole(value, "Endingartími", 1, 500) : null;
  const installed = historic(project.installed);
  const replaced = historic(project.replaced);
  const repaired = historic(project.repaired);
  ensure(
    !installed ||
      ((!replaced || installed <= replaced) &&
        (!repaired || installed <= repaired)),
    "Viðgerð eða endurnýjun getur ekki verið eldri en uppsetning.",
  );
  const base = replaced ?? installed;
  const min = duration(project.minimum),
    typical = duration(project.typical),
    max = duration(project.maximum);
  ensure(
    (!min && !max) ||
      (typical && (!min || min <= typical) && (!max || max >= typical)),
    "Gefðu upp dæmigerðan endingartíma innan valinna marka.",
  );
  const left = (years: number | null) =>
    years && base ? Math.max(0, base + years - year) : null;
  return { remaining: left(typical), earliest: left(min), latest: left(max) };
}
function status(
  condition: Project["condition"],
  remaining: number | null,
  start: number | null,
) {
  if (condition === "confirmed")
    return { color: "red", reason: "Viðhaldsþörf staðfest af notanda" };
  if (condition === "inspect")
    return { color: "orange", reason: "Notandi mælir með skoðun" };
  const nearest = Math.min(
    start ?? Infinity,
    remaining === null ? Infinity : remaining * 12,
  );
  if (nearest <= 12)
    return {
      color: "orange",
      reason: "Áætlað verk eða lok endingartíma innan árs",
    };
  if (nearest <= 60 || condition === "planned")
    return { color: "yellow", reason: "Viðhald á dagskrá eða innan fimm ára" };
  if (condition === "good" || remaining !== null)
    return { color: "green", reason: "Lítil áætluð þörf næstu fimm ár" };
  return { color: "grey", reason: "Upplýsingar skortir um ástand og endingu" };
}

// Apply all factors as one fraction and round each event once to nearest ISK.
function eventCost(project: Project, reserve: number, growth: number) {
  const quantity = scaled(project.quantity, "Magn");
  const vat = project.vat ? scaled(project.vat, "VSK", true) : 0;
  const index = Boolean(project.fromIndex || project.toIndex);
  const from = index ? scaled(project.fromIndex, "Grunnvísitala") : SCALE;
  const to = index ? scaled(project.toIndex, "Ný vísitala") : SCALE;
  const expected = project.expected
    ? parseKr(project.expected, "Einingarverð")
    : null;
  const low = project.low ? parseKr(project.low, "Lágt mat") : expected;
  const high = project.high ? parseKr(project.high, "Hátt mat") : expected;
  if (expected === null) {
    ensure(
      low === null && high === null,
      "Gefðu einnig upp líklegt einingarverð.",
    );
    return null;
  }
  ensure(
    low !== null && high !== null && low <= expected && expected <= high,
    "Líklegt verð þarf að vera innan verðbils.",
  );
  const prices = { low, expected, high };
  const numerator =
    BigInt(quantity) *
    BigInt(to) *
    BigInt(PERCENT + vat) *
    BigInt(PERCENT + reserve);
  const denominator = BigInt(SCALE) * BigInt(from) * BigInt(PERCENT) ** 2n;
  return (level: Level, offset: number) => {
    const years = BigInt(Math.floor(offset / 12));
    const n =
      BigInt(prices[level]) * numerator * BigInt(PERCENT + growth) ** years;
    const d = denominator * BigInt(PERCENT) ** years;
    return safe(Number((n + d / 2n) / d));
  };
}

type Event = { offset: number; costs: Record<Level, number> };
function work(
  project: Project,
  startMonth: number,
  reserve: number,
  growth: number,
  building: Building,
  count: number,
) {
  const remaining = life(project, Math.floor(startMonth / 12));
  const duration = whole(project.months, "Fjöldi mánaða", 1, 60);
  const repeat = project.repeat
    ? whole(project.repeat, "Tíðni", 1, 500) * 12
    : null;
  const start = project.auto
    ? remaining.remaining === null
      ? null
      : remaining.remaining * 12
    : project.start
      ? monthId(project.start) - startMonth
      : null;
  ensure(start === null || start >= 0, "Veldu núverandi mánuð eða síðar.");
  if (project.reference)
    ensure(
      monthId(project.reference) <= startMonth,
      "Verðviðmið má ekki vera í framtíðinni.",
    );
  if (project.inspection) monthId(project.inspection);
  const quality = status(project.condition, remaining.remaining, start);
  const weights = shares(building, project, count);
  const cost = eventCost(project, reserve, growth);
  const events: Event[] = [];
  if (start !== null && cost) {
    for (let month = start; month < MONTHS; month += repeat ?? MONTHS) {
      events.push({
        offset: month,
        costs: {
          low: cost("low", month),
          expected: cost("expected", month),
          high: cost("high", month),
        },
      });
    }
  }
  const label = [project.component, project.scope].filter(Boolean).join(" · ");
  return {
    label,
    ...remaining,
    ...quality,
    weights,
    duration,
    events,
    first: start === null ? null : monthLabel(startMonth + start),
    priced: cost !== null,
    fund: project.useFund && project.allocation !== "individual",
    today: cost ? cost("expected", 0) : null,
  };
}

type Work = ReturnType<typeof work>;
type Charges = { fundable: number[]; private: number[] };
function installments(
  charges: Charges[],
  offset: number,
  job: Work,
  amounts: number[],
  count: number,
) {
  // Spread extra krónur across months and units. Both row and column
  // sums reconcile, even if a unit owes less than one ISK per month.
  const duration = job.duration;
  let next = 0;
  for (let i = 0; i < count; i++) {
    const floor = Math.floor(amounts[i] / duration);
    const rem = amounts[i] % duration;
    for (let m = 0; m < duration; m++) {
      const line = (charges[offset + m] ??= {
        fundable: Array(count).fill(0),
        private: Array(count).fill(0),
      });
      const units = job.fund ? line.fundable : line.private;
      units[i] = safe(
        units[i] + floor + Number((m - next + duration) % duration < rem),
      );
    }
    next = (next + rem) % duration;
  }
}

function cashFlow(
  charges: Charges[],
  start: number,
  count: number,
  opening: number,
  monthly: number,
) {
  let balance = opening;
  const extra: number[] = Array(count).fill(0);
  let used = 0;
  let savings = 0;
  const rows = Array.from({ length: charges.length }, (_, m) => {
    balance = safe(balance + monthly);
    const line = charges[m];
    const shared = line ? sum(line.fundable) : 0;
    const draw = Math.min(balance, shared);
    balance -= draw;
    used = safe(used + draw);
    const credits =
      draw > 0 ? allocateKr(draw, line.fundable) : Array(count).fill(0);
    const required = credits.map((credit: number, i: number) =>
      line ? safe(line.fundable[i] - credit + line.private[i]) : 0,
    );
    required.forEach((amount, i) => (extra[i] = safe(extra[i] + amount)));
    const cumulative = sum(extra);
    savings = Math.max(savings, Math.ceil(cumulative / (m + 1)));
    return {
      month: monthLabel(start + m),
      draw,
      balance,
      required,
      total: sum(required),
      gross: safe(sum(required) + draw),
    };
  });
  return { rows, extra, used, balance, savings, total: sum(extra) };
}

export function forecast(
  building: Building,
  projects: Project[],
  now: string,
  level: Level = "expected",
) {
  const count = whole(building.units, "Fjöldi íbúða", 1, MAX_UNITS);
  const opening = parseKr(building.fund, "Staða sjóðs");
  const monthly = parseKr(building.monthly, "Mánaðarlegt framlag");
  const reserve = scaled(building.reserve, "Ófyrirséð", true);
  const growth = scaled(building.growth, "Árleg hækkun", true);
  const start = monthId(now);
  ensure(projects.length <= MAX_PROJECTS, "Of mörg verk í einni áætlun.");
  const seen = new Set<string>();
  const jobs = projects.map((p, i) => {
    try {
      ensure(p.component, "Veldu byggingarhluta.");
      const key = [p.component, p.scope, p.action]
        .map((v) => v.toLowerCase().trim().replace(/\s+/g, " "))
        .join("|");
      ensure(
        !seen.has(key),
        "Sami verkþáttur er þegar skráður. Aðgreindu umfang í lýsingu ef um fleiri verk er að ræða.",
      );
      seen.add(key);
      return work(p, start, reserve, growth, building, count);
    } catch (e) {
      throw Error(`Verk ${i + 1}. ${(e as Error).message}`);
    }
  });
  const charges: Charges[] = [];
  const units: number[] = Array(count).fill(0);
  const annual = Array.from({ length: 20 }, (_, i) => ({
    start: monthLabel(start + i * 12),
    end: monthLabel(start + i * 12 + 11),
    cost: 0,
    cumulative: 0,
    labels: [] as string[],
  }));
  let initial = 0,
    today = 0,
    low = 0,
    high = 0;
  for (const job of jobs) {
    job.events.forEach(({ offset, costs }, i) => {
      const gross = costs[level];
      if (!i) initial = safe(initial + gross);
      if (!offset) today = safe(today + gross);
      low = safe(low + costs.low);
      high = safe(high + costs.high);
      const row = annual[Math.floor(offset / 12)];
      row.cost = safe(row.cost + gross);
      row.labels.push(job.label);
      const amounts = allocateKr(gross, job.weights);
      amounts.forEach((amount, i) => (units[i] = safe(units[i] + amount)));
      installments(charges, offset, job, amounts, count);
    });
  }
  let cumulative = 0;
  for (const row of annual)
    row.cumulative = cumulative = safe(row.cost + cumulative);
  const cash = cashFlow(charges, start, count, opening, monthly);
  ensure(
    sum(units) === cumulative && cash.total + cash.used === cumulative,
    "Greiðslur stemma ekki.",
  );
  return {
    jobs,
    cash,
    units,
    initial,
    today,
    low,
    high,
    annual,
    five: annual[4].cumulative,
    ten: annual[9].cumulative,
    twenty: cumulative,
    incomplete: jobs.filter((j) => !j.priced || !j.first).length,
  };
}
export type Forecast = ReturnType<typeof forecast>;
