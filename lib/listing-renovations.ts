// Deterministic Icelandic renovation extraction from advertisement text. No
// model, no network and no clock: relative dates ("fyrir fimm árum") resolve
// against the advertisement's own publication date, never against today.
// Rules, precedence and limitations: docs/RENOVATION_EXTRACTION.md.
//
// A claim is structured data plus, when it comes from text, a short evidence
// excerpt: the matched clause, at most EVIDENCE_MAX characters, with contact
// details redacted. Never the whole description. The advertisement key, URL
// and provider on the enclosing listing give the source. Even a building-level
// claim stays attached to that listing.
export const COMPONENT = {
  roof: "Þak",
  covering: "Þakjárn",
  windows: "Gluggar",
  glass: "Gler",
  supply: "Neysluvatnslagnir",
  sewer: "Frárennslislagnir",
  drainage: "Dren",
  exterior: "Ytra byrði",
  rendering: "Múrhúð",
  cracks: "Sprunguviðgerðir",
  balconies: "Svalir",
  wiring: "Rafmagn",
  kitchen: "Eldhús",
  bathroom: "Baðherbergi",
  radiators: "Ofnar",
  heating: "Hitaveitulagnir",
};
export type Component = keyof typeof COMPONENT;
export const ACTION = {
  replacement: "endurnýjun",
  painting: "málun",
  repair: "viðgerð",
  unspecified: "ótilgreint verk",
};
export const SCOPE = {
  unit: "íbúð",
  building: "hús",
  unknown: "óvíst hvar",
};
export const STAGE = {
  completed: "Lokið",
  planned: "Fyrirhugað",
  underway: "Í vinnslu",
  required: "Nauðsynlegt",
  recommended: "Mælt með",
  cancelled: "Hætt við",
  negated: "Neitað í lýsingu",
  unconfirmed: "Óljóst",
};
export type Claim = {
  component: Component;
  action: keyof typeof ACTION;
  scope: keyof typeof SCOPE;
  stage: keyof typeof STAGE;
  extent: "partial" | "full" | "unknown";
  from: number | null;
  to: number | null;
  estimated: boolean;
  confidence: "low" | "medium" | "high";
  verified: boolean;
  // Supporting excerpt for an extracted claim. Absent on reviewed claims.
  evidence?: string;
};
export type Renovation = Claim & { discoveredAt: string };

export const EVIDENCE_MAX = 120;

// ------------------------------------------------------------------ matching
// These are matching rules for Icelandic text, not a condition assessment.
// JavaScript's \b and \w are ASCII-only and would cut words at Icelandic
// letters, so word edges are Unicode lookarounds. All text is lower-cased
// (Icelandic locale) before matching.
const B = "(?<![\\p{L}\\p{N}])";
const E = "(?![\\p{L}\\p{N}])";
const alt = (p: string | string[]) => (Array.isArray(p) ? p.join("|") : p);
const words = (p: string | string[]) =>
  new RegExp(`${B}(?:${alt(p)})${E}`, "u");
const every = (p: string | string[]) =>
  new RegExp(`${B}(?:${alt(p)})${E}`, "gu");

// Component dictionary. A flag refines a pattern: "partial" for a part of the
// component (rafmagnstafla, þakrennur, suðurgluggar), "adverbial" for "að
// utan" style modifiers that yield to a named component, "repair" for words
// that are repairs by definition, "singular" for "ofn" (oven or radiator).
type Flag = "partial" | "adverbial" | "repair" | "singular";
const GLUGG = "(?:i|a|ar|ana|ann|arnir|um|unum|anna|ans|inn|anum)";
const PARTS: [Component, string, Claim["scope"], Flag?][] = [
  [
    "roof",
    "þak(?:i|s|ið|inu|sins)?|þök(?:in|um|unum)?|þakklæðning\\p{L}*|þakskipt\\p{L}*|þakviðger\\p{L}*",
    "building",
  ],
  [
    "roof",
    "þakrenn\\p{L}*|þakkant\\p{L}*|þakniðurf\\p{L}*",
    "building",
    "partial",
  ],
  [
    "covering",
    "þakjárn\\p{L}*|þakpapp\\p{L}*|þakdúk\\p{L}*|þakplöt\\p{L}*|(?:báru)?járn(?:i|ið|inu)? á þak(?:i|inu)",
    "building",
  ],
  [
    "windows",
    `glugg${GLUGG}|gluggakarm\\p{L}*|gluggaskipt\\p{L}*|gluggaumbúnað\\p{L}*`,
    "unknown",
  ],
  ["windows", `\\p{L}+glugg${GLUGG}`, "unknown", "partial"],
  [
    "glass",
    "\\p{L}*gler(?:i|ið|inu|s|sins|ja|jum|in)?|rúð(?:a|u|ur|um|urnar|unum|na|nanna|an|una)",
    "unknown",
  ],
  [
    "supply",
    "neysluvatn\\p{L}*|(?:kalda|heita)?vatnsl(?:ögn|agn)\\p{L}*|vatnsrör\\p{L}*",
    "unknown",
  ],
  ["sewer", "sk[oó]lp\\p{L}*|frárennsli\\p{L}*|klóak\\p{L}*", "unknown"],
  [
    "drainage",
    "dren(?:i|ið|inu|s|sins|a|að|aður|uð|un\\p{L}*|lögn\\p{L}*|lagn\\p{L}*|kerf\\p{L}*)?|drenað\\p{L}*",
    "building",
  ],
  [
    "exterior",
    "að utan|utanhúss|utan á hús(?:ið|inu)|húsið utan",
    "building",
    "adverbial",
  ],
  [
    "exterior",
    "ytra byrð\\p{L}*|útvegg\\p{L}*|utanhúss\\p{L}+|(?:múr|steni|ál|timbur)?klæðning\\p{L}*",
    "building",
  ],
  [
    "rendering",
    "heilmúr\\p{L}*|múrhúð\\p{L}*|endurmúr\\p{L}*|múrun\\p{L}*|múrað\\p{L}*|múruð\\p{L}*",
    "building",
  ],
  [
    "cracks",
    "sprung(?:a|u|ur|um|urnar|unum|na|nanna)|sprunguviðger\\p{L}*|(?:múr|steypu)viðger\\p{L}*",
    "building",
    "repair",
  ],
  [
    "balconies",
    "sval(?:ir|irnar|a|anna)|svöl(?:um|unum)|svalagólf\\p{L}*|svalaskipt\\p{L}*",
    "unknown",
  ],
  ["balconies", "svalahandri\\p{L}*", "unknown", "partial"],
  [
    "wiring",
    "rafmagn(?:ið|i|inu|s|sins)?|raflagn\\p{L}*|raflögn\\p{L}*|rafmagnsl(?:ögn|agn)\\p{L}*|rafkerf\\p{L}*",
    "unknown",
  ],
  [
    "wiring",
    "rafmagnst(?:afl|öfl)\\p{L}*|raft(?:afl|öfl)\\p{L}*",
    "unknown",
    "partial",
  ],
  ["kitchen", "eldhús(?:ið|i|inu|s|sins)?|eldhúsinnrétting\\p{L}*", "unit"],
  ["kitchen", "eldhústæk\\p{L}*", "unit", "partial"],
  [
    "bathroom",
    "baðherberg(?:i|ið|inu|is|isins|in|jum|ja)|bað(?:ið|i|inu|s)?|snyrting(?:u|in|una|ar)?",
    "unit",
  ],
  [
    "radiators",
    "(?:miðstöðvar|pott|panel)?ofn(?:ar|a|arnir|ana|um|unum|anna)|ofnakerf\\p{L}*",
    "unknown",
  ],
  ["radiators", "ofn(?:inn|i|inum|s)?", "unknown", "singular"],
  [
    "heating",
    "(?:hita|hitaveitu|ofna|miðstöðvar)l(?:ögn|agn)\\p{L}*|hitakerf\\p{L}*|hitaveitugrind\\p{L}*|hitagrind\\p{L}*|gólfhit\\p{L}*|hitaveit(?:a|u|an|unni|unnar)",
    "unknown",
  ],
];
const MENTION = PARTS.map(([component, p, scope, flag]) => ({
  component,
  re: every(p),
  scope,
  flag,
}));
const DEFAULT_SCOPE = Object.fromEntries(
  Object.keys(COMPONENT).map((c) => [c, PARTS.find(([k]) => k === c)![2]]),
) as Record<Component, Claim["scope"]>;
const FOCUS = Object.fromEntries(
  Object.keys(COMPONENT).map((c) => [
    c,
    words(PARTS.filter(([k]) => k === c).map(([, p]) => p)),
  ]),
) as Record<Component, RegExp>;

// Action vocabulary: participles, infinitives and nouns.
const NEW =
  "ný|nýr|nýtt|nýja|nýjan|nýju|nýjum|nýjar|nýir|nýjir|nýrri|nýrra|nýrrar|nýs|nýjasta|nýjustu|nýleg\\p{L}*";
const INF =
  "skipta|endurnýja|mála|gera|laga|lagfæra|drena|klæða|heilmúra|taka|setja";
const PAINT = [
  "mál(?:a|að|aður|aða|aðar|aðir|aðri|aði|uð|uðu|un|unin|unar|uninni|ning\\p{L}*)",
  "nýmál\\p{L}*",
  "\\p{L}+mál(?:un|að|uð)\\p{L}*",
];
const REPAIR = [
  "gert við",
  "gerð(?:ar|ir|ur)? við",
  "gerði við",
  "gerðu við",
  "gera við",
  "\\p{L}*viðger(?:ð|t)\\p{L}*",
  "lagfær\\p{L}*",
  "lagað\\p{L}*",
  "löguð\\p{L}*",
  "lagaði\\p{L}*",
  "(?<=að )laga",
  "heilmúr\\p{L}*",
  "endurmúr\\p{L}*",
  "múrað\\p{L}*",
  "múruð\\p{L}*",
  "fóðr(?:a|að|uð|un)\\p{L}*",
  "yfirfar\\p{L}*",
  "þéttað\\p{L}*",
  "þétting\\p{L}*",
];
const REPLACE = [
  "(?:skipt|skipti|skiptu|skipta)(?: \\p{L}+){0,2} (?:um|út)",
  "(?:glugga|þak|gler|lagna|ofna|rúðu|járn|svala)skipt\\p{L}*",
  "endurnýj\\p{L}*",
  "\\p{L}+endurnýjun\\p{L}*",
  NEW,
  "(?:ný)?uppger[ðt]\\p{L}*",
  "endurger[ðt]\\p{L}*",
  "endurbygg\\p{L}*",
  "endursteyp\\p{L}*",
  "standset\\p{L}*",
  "(?:tek(?:ið|in|inn|nir|nar)|taka|tekur|tók|tóku) í gegn",
  "klætt",
  "klædd\\p{L}*",
  "klæða",
  "drena",
  "drenað\\p{L}*",
  "drenuð",
  "lagt nýtt",
  "lögð ný\\p{L}*",
];
const GENERIC = [
  "framkvæmd\\p{L}*",
  "endurbót\\p{L}*",
  "endurbæt\\p{L}*",
  "viðhald\\p{L}*",
  "huga að",
];
const PAINTS = words(PAINT);
const REPAIRS = words(REPAIR);
const REPLACES = words(REPLACE);
const GENERICS = words(GENERIC);
const ACTIONS = words([...PAINT, ...REPAIR, ...REPLACE, ...GENERIC]);
const ACTION_PHRASES = every([...PAINT, ...REPAIR, ...REPLACE, ...GENERIC]);

// Stage cues, tested in the order of stageOf().
const CANCELLED = words(
  "hætt (?:var |hefur verið |hafði verið )?við|(?:fallið|horfið) (?:var |hefur verið )?frá|aflýst\\p{L}*|ekki varð af|ekkert varð úr",
);
const UNKNOWN = words(
  "(?:ekki|óvíst|óljóst) (?:er |var )?(?:vitað|kunnugt)|óvíst|óljóst|óþekkt\\p{L}*|liggur ekki fyrir|ekki liggur fyrir",
);
const NO_NEED = words(
  "(?:engin|ekki) þörf|(?:þarf|þurfa|þarfnast) ekki|ekki (?:þarf|þurfa)",
);
const NOT_ONLY = every("ekki (?:aðeins|einungis|bara|síst|einasta)");
const NOT_ORIGINAL = words("ekki (?:\\p{L}+ )?upprunaleg\\p{L}*");
const NEGATED = words(
  "ekki|aldrei|hvorki|né|engin|engar|engir|enginn|ekkert|óendurnýj\\p{L}*",
);
const UNDERWAY = words(
  "verið (?:er |var )?að|er verið að|unnið (?:er |var )?(?:að|við)|stand(?:a|i) yfir|stendur yfir|í gangi|í vinnslu|í framkvæmd|(?:eru|er) (?:hafnar|hafin|hafið|hafinn)|langt komn\\p{L}*|á lokastigi|yfirstandandi",
);
const PARTICIPLE =
  "skipt|endurnýj\\p{L}*|mál(?:að|uð)\\p{L}*|lagfær\\p{L}*|lagað\\p{L}*|gert|gerð\\p{L}*|ráðist|farið|klárað\\p{L}*|tekin?|tekn\\p{L}*|sett\\p{L}*|drenað\\p{L}*|heilmúr\\p{L}*|klætt|klædd\\p{L}*|framkvæmd\\p{L}*";
const PLANNED = words([
  "fyrirhug\\p{L}*",
  "áform\\p{L}*",
  "áætl\\p{L}*",
  "ráðger\\p{L}*",
  "stendur til",
  "til stendur",
  "í undirbúningi",
  "útboð\\p{L}*",
  "boðin? út",
  "frestað\\p{L}*",
  "á frest",
  "(?<!(?:tími|tímabært|þörf|kominn|komið|ástæða|ráð|kostur) )á að",
  "eiga að",
  "samþykk\\p{L}* (?:hefur verið |var )?(?:að|framkvæmd\\p{L}*|endurnýj\\p{L}*|viðgerð\\p{L}*|málun\\p{L}*|útboð\\p{L}*)",
  "(?:hefur|hafa) (?:verið )?samþykkt\\p{L}*",
  "búið (?:er )?að samþykkja",
  `mun(?:u)? (?:\\p{L}+ ){0,2}(?:verða|fara|ráðast|${INF})`,
  `verð(?:ur|a) (?:\\p{L}+ ){0,2}(?:${PARTICIPLE})`,
  `(?:${PARTICIPLE}) verð(?:ur|a)`,
]);
const REQUIRED = words(
  "þarf|þurfa|þurfi|þurft|þarfn\\p{L}*|nauðsyn\\p{L}*|brýn\\p{L}*|kominn tími|komið að|komin(?:n)? á tíma|tímabær\\p{L}*|þörf á|þörf fyrir|krefst|krefjast|kall(?:a|ar) á|á eftir að|eftir að (?:skipta|mála|endurnýja|gera|laga|klára|ljúka)",
);
const RECOMMENDED = words(
  "ætti|ættu|æskileg\\p{L}*|mælt (?:er |var )?með|mælst (?:er |var )?til|mæl(?:um|ir|i|ist) með|ráðlag\\p{L}*|ráðleg\\p{L}*|lagt (?:er |var )?til|væri (?:gott|ráð|skynsamlegt|æskilegt)|mætti",
);
const HEDGE = new RegExp(
  `${B}(?:mögulega|hugsanlega|líklega|sennilega|trúlega|væntanlega|virðist|virðast|ef til vill|kann að|gæti|gætu|óstaðfest\\p{L}*)${E}|\\?`,
  "u",
);
const FUTURE = words(
  "næsta (?:sumar|vor|haust|vetur|ár)|næstkomandi|á næst\\p{L}* (?:ári|árum|mánuðum|misserum|vikum)|á komandi \\p{L}+|framundan|fram undan|að ári|innan tíðar|á næstunni",
);
const ORIGINAL = words(
  "upprunaleg\\p{L}*|óendurnýj\\p{L}*|óbreytt\\p{L}*|frá byggingu\\p{L}*|frá upphafi",
);
const DONE = words([
  "(?:skipt|skipti|skiptu)(?: (?:var|voru|hefur verið|hafði verið|hafa verið|verið))?(?: nýlega)? (?:um|út)",
  "endurnýj(?:að|uð|aði)\\p{L}*",
  NEW,
  "nýlega",
  "(?:ný)?uppger[ðt]\\p{L}*",
  "endurger[ðt]\\p{L}*",
  "endurbyggð\\p{L}*",
  "endurbyggt",
  "endursteypt\\p{L}*",
  "standsett\\p{L}*",
  "tek(?:ið|in|inn|nir|nar) í gegn",
  "tók(?:u)? í gegn",
  "klætt",
  "klædd\\p{L}*",
  "drenað\\p{L}*",
  "drenuð",
  "lagt nýtt",
  "lögð ný\\p{L}*",
  "mál(?:að|aður|aða|aðar|aðir|aðri|aði|uð|uðu)",
  "\\p{L}+mál(?:að|uð)\\p{L}*",
  "nýmál\\p{L}*",
  "gert við",
  "gerð(?:ar|ir|ur)? við",
  "gerði við",
  "gerðu við",
  "\\p{L}*viðgert",
  "lagfær(?:t|ð|ði|ðu)\\p{L}*",
  "lagað\\p{L}*",
  "löguð\\p{L}*",
  "lagaði\\p{L}*",
  "heilmúr(?:að|uð)\\p{L}*",
  "endurmúr(?:að|uð)\\p{L}*",
  "múrað\\p{L}*",
  "múruð\\p{L}*",
  "fóðr(?:að|uð)\\p{L}*",
  "yfirfar(?:ið|in|inn|nar|nir)",
  "þéttað\\p{L}*",
  "framkvæmd(?:ar|ur)",
  "framkvæmt",
  "lokið",
  "lauk",
  "klárað\\p{L}*",
  "kláruð\\p{L}*",
  "búið (?:er |var |hefur verið )?að",
  "búin\\p{L}* að",
  "endurbætt\\p{L}*",
  "að baki",
  "(?:á )?(?:síðust\\p{L}*|undanförn\\p{L}*|undanfarin\\p{L}*|liðnum) (?:ár|misser)\\p{L}*",
  `lét\\p{L}* (?:\\p{L}+ )?(?:${INF})`,
  "sett\\p{L}* (?:var |voru |hefur verið |hafa verið )?(?:upp )?ný\\p{L}*",
  "setti\\p{L}* (?:upp )?ný\\p{L}*",
]);
const SAYSO = words(
  "að sögn|samkvæmt (?:seljanda|seljendum|eiganda|eigendum|upplýsingum)",
);
// A list item under a header ("Framkvæmdir:") that only describes a room.
const DESCRIPTIVE = words(
  "bjart\\p{L}*|björt\\p{L}*|rúmgó\\p{L}*|falleg\\p{L}*|snyrtileg\\p{L}*|góð\\p{L}*|gott|stór\\p{L}*|lítil\\p{L}*|lítið|opið|opin\\p{L}*|skemmtileg\\p{L}*|vandað\\p{L}*|vönduð\\p{L}*|hlýleg\\p{L}*|notaleg\\p{L}*|með|útsýni\\p{L}*",
);

const PARTIAL_WORDS = [
  "að hluta(?: til)?",
  "hluta",
  "hluti",
  "hlutann",
  "hlutar",
  "sum(?:ir|um|a|t)",
  "sumar(?= (?!\\d)\\p{L})",
  "nokkr(?:a|ar|ir|um)",
  "nokkur",
  "að mestu(?: leyti)?",
  "lítillega",
  "einn",
  "eina",
  "einum",
  "á einni hlið",
  "(?:suður|norður|austur|vestur|götu|garð|bak|fram)(?:hlið|gafl|hluta)\\p{L}*",
  "að framan",
  "að aftan",
  "götumegin",
  "garðmegin",
  "í (?:suður|norður|austur|vestur)(?:átt)?",
  "handri\\p{L}*",
];
const FULL_WORDS = [
  "all(?:a|ar|ir|an|ri|ra|ur)",
  "allt(?! að)",
  "öll(?:u|um)?",
  "að fullu",
  "alfarið",
  "algjörlega",
  "algerlega",
  "í heild\\p{L}*",
  "heildar\\p{L}+",
  "frá grunni",
  "að öllu leyti",
  "heilmúr\\p{L}*",
];
const PARTIAL = words(PARTIAL_WORDS);
const FULL = words(FULL_WORDS);
const PARTIAL_ALL = every(PARTIAL_WORDS);
const FULL_ALL = every(FULL_WORDS);

// Scope markers. Kitchens and bathrooms are units unless the common property
// (sameign) is named.
const BUILDING = every(
  "sameig\\p{L}*|húsfélag\\p{L}*|hús(?:ið|inu|sins)|blokk\\p{L}*|fjölbýl\\p{L}*|stigagang\\p{L}*|stigahús\\p{L}*|íbúð(?:ir|um|irnar|unum|anna)",
);
const UNIT = every("íbúð(?:in|inni|ina|arinnar|ar)?|séreign\\p{L}*");
const SHARED = words("sameig\\p{L}*");
const HOUSE = words(
  "hús|húsið|húsinu|hússins|blokk(?:in|ina|inni|arinnar)?|fjölbýlishús(?:ið|inu|sins)?|húseign(?:in|ina|inni|arinnar)?|húsfélag\\p{L}*",
);
const CLAD = words("klætt|klædd\\p{L}*");
// Words that may sit next to a component in a list without making it a
// separate statement: "og gluggar í stofu 2018" shares the verb, "og
// baðherbergi er rúmgott" does not.
const FILLER = every([
  "og",
  "eða",
  "né",
  "ásamt",
  "auk",
  "einnig",
  "líka",
  "bæði",
  "svo",
  "sem",
  "þá",
  "hvorki",
  "ekki",
  "árið",
  "árinu",
  "ári",
  "(?:í|á|úr|undir|inni í|inni á) (?:\\p{L}+ )?\\p{L}+",
]);
const OUTBUILDING =
  "bílskúr|bílskýl|bílastæð|garðhús|geymsluskúr|skúr|sólstof|sólpall|pall|gróðurhús|verönd|inngang|tröpp|stiga|anddyri|geymslu|innkeyrslu|útidyr";
// "Þak yfir bílastæði", "bílskúr með nýju þaki": not the building's roof.
const CARPORT = new RegExp(`^\\s+(?:yfir|á)\\s+(?:${OUTBUILDING})`, "u");
const CARPORT_BEFORE = new RegExp(
  `${B}(?:${OUTBUILDING})\\p{L}*(?:\\s+\\p{L}+){0,2}\\s+$`,
  "u",
);
const APPLIANCE = words(
  "eldhús\\p{L}*|helluborð\\p{L}*|háf\\p{L}*|uppþvottavél\\p{L}*|örbylgjuofn\\p{L}*|\\p{L}*tæki\\p{L}*|bakstursofn\\p{L}*|gufuofn\\p{L}*",
);
// "Skipt um gler í gluggum": the windows are where, not what.
const LOCATIVE = new RegExp(
  `(?:^|[\\s,])(?:í|á|úr|undir|inni í|inni á|inn í|ofan á|utan á)(?:\\s+(?!(?:að|og|en|eða|um|út|var|voru|er|eru|hefur|hafa)${E})[\\p{L}\\p{N}]+){0,2}\\s+$`,
  "u",
);
const LOCATIVE_LIST =
  /(?:^|[\s,])(?:í|á|inni í|inni á)\s+[\p{L}\p{N}]+(?:\s*(?:,|og|eða)\s*[\p{L}\p{N}]+){0,3}\s*(?:,|og|eða)\s*$/u;
const DATIVE = /(?:i|inu|um|unum)$/u;
const SEPARATOR = new RegExp(`,|${B}(?:og|né|eða|ásamt|auk)${E}`, "gu");

// ---------------------------------------------------------------- dates
type Pub = { year: number; month: number };
type When = Pick<Claim, "from" | "to" | "estimated">;
type Span = When & { index: number; end: number; ignore?: boolean };
const MONTHS =
  "janúar|febrúar|mars|apríl|maí|júní|júlí|ágúst|september|október|nóvember|desember";
const NUMBER: Record<string, number> = {
  einu: 1,
  tveimur: 2,
  tveim: 2,
  þremur: 3,
  þrem: 3,
  fjórum: 4,
  fimm: 5,
  sex: 6,
  sjö: 7,
  átta: 8,
  níu: 9,
  tíu: 10,
  ellefu: 11,
  tólf: 12,
  þrettán: 13,
  fjórtán: 14,
  fimmtán: 15,
  sextán: 16,
  sautján: 17,
  átján: 18,
  nítján: 19,
  tuttugu: 20,
  þrjátíu: 30,
  fjörutíu: 40,
  fimmtíu: 50,
};
const NUM = `\\d{1,2}|${Object.keys(NUMBER).join("|")}`;
const YR = "1[89]\\d\\d|20\\d\\d";
const ABOUT = "um það bil|í kringum|kringum|ca|um|nálægt|nærri";
const OVER = "rúmum|rúmlega|ríflega|meira en|yfir";
const UNDER = "tæpum|tæplega|innan við|minna en";
const NOT_A_YEAR =
  "(?!\\s*(?:m2|m²|fm|fer\\p{L}*|kr\\p{L}*|m\\.?kr|millj\\p{L}*|þús\\p{L}*|%|cm|mm|stk|lítr\\p{L}*|kw\\p{L}*))";
const CONSTRUCTION = new RegExp(
  `${B}(?:byggt|byggð\\p{L}*|bygging\\p{L}*|reist\\p{L}*|verð\\p{L}*|kr\\.?|nr\\.?|númer|fastanúmer)\\s*(?:árið|á árunum|um|í|ca|um það bil)?\\s*$`,
  "u",
);
const RE_RANGE = new RegExp(
  `${B}(?:(${ABOUT})\\s+)?(?:(?:á árunum|árin|frá árinu|frá|milli|á milli)\\s+)?(${YR})\\s*(-|–|—|/|til|og)\\s*(${YR}|\\d\\d)(?!\\d)${NOT_A_YEAR}`,
  "gu",
);
const RE_YEAR = new RegExp(
  `${B}(?:(${ABOUT})\\s+)?(?:(?:árið|árinu|ársins|ári)\\s+)?(?:(?:sumar|vor|haust|vetur)(?:ið|inu)?\\s+)?(?:(?:í\\s+)?(?:${MONTHS})\\s+)?(${YR})(?!\\d)${NOT_A_YEAR}`,
  "gu",
);
const RE_DECADE = new RegExp(
  `${B}(?:á|um)\\s+(?:miðjum\\s+)?(sjöunda|áttunda|níunda|tíunda)\\s+áratug(?:num|i|inum)?(?:\\s+síðustu aldar)?${E}`,
  "gu",
);
const RE_MILLENNIUM = every(
  "(?:um|kringum|í kringum) aldamót(?:in)?|upp úr aldamótum",
);
const RE_AGO = new RegExp(
  `${B}fyrir\\s+(?:(${ABOUT}|${OVER}|${UNDER})\\s+)?(?:(${NUM})(?:\\s*(?:-|–|til|eða)\\s*(${NUM}))?\\s+)?(árum|ári|áratugum|áratug|mánuðum|mánuði)(?:\\s+síðan)?${E}`,
  "gu",
);
const RE_FEW = new RegExp(
  `${B}fyrir\\s+(nokkrum|fáeinum|fáum|örfáum|allmörgum|mörgum)\\s+(árum|mánuðum)(?:\\s+síðan)?${E}`,
  "gu",
);
const RE_LAST_YEAR = every(
  "í fyrra|á síðasta ári|síðasta ár|á síðastliðnu ári|síðastliðið ár|síðastliðnu ári",
);
const RE_THIS_YEAR = every("á þessu ári|nú í ár|í ár|á árinu(?!\\s*\\d)");
const RE_NEXT_YEARS = new RegExp(
  `${B}á (?:allra )?(?:næstu|komandi) (?:(${NUM}) )?árum${E}`,
  "gu",
);
const RE_NEXT_YEAR = every(
  "á næsta ári|næsta ár|að ári|á komandi ári|næstkomandi ár",
);
const RE_MONTH = new RegExp(
  `${B}(?:í\\s+)?(${MONTHS})(?:mánuði)?\\s+(síðastliðinn|síðastliðnum|síðastliðið|síðastliðnu|næstkomandi|komandi)${E}`,
  "gu",
);
const RE_SEASON = new RegExp(
  `${B}(síðastliðið|síðastliðinn|síðastliðnu|síðasta|liðið|liðinn|nú í|í|þetta|næsta|næstkomandi|komandi)\\s+(sumar|vor|haust|vetur)(?:ið|inu|s)?${E}`,
  "gu",
);
const RE_SEASON_AFTER = new RegExp(
  `${B}(sumar|vor|haust|vetur)(?:ið|inu)?\\s+(síðastliðið|síðastliðinn|síðastliðnu|næstkomandi)${E}`,
  "gu",
);
const SEASON: Record<string, [number, number]> = {
  vor: [3, 5],
  sumar: [6, 8],
  haust: [9, 11],
  vetur: [12, 2],
};

const number = (x: string) => (/^\d+$/u.test(x) ? Number(x) : NUMBER[x]);
const near = (q: string | undefined, list: string) =>
  !!q && new RegExp(`^(?:${list})$`, "u").test(q);

// The occurrence of a season relative to publication. "past": the last one
// that has ended ("sl. sumar"); "started": the last one that has begun (past
// tense "í sumar"); "current": the next one not yet over (future "í sumar");
// "coming": the next one not yet begun ("næstkomandi"); "next": the one after
// the current or this calendar year's ("næsta sumar").
function seasonYear(
  name: string,
  mode: string,
  pub: Pub,
): [number, number] | null {
  const [sm, em] = SEASON[name];
  const t = pub.year * 12 + pub.month - 1;
  const start = (y: number) => y * 12 + sm - 1;
  const end = (y: number) => (em < sm ? y + 1 : y) * 12 + em - 1;
  const years = [-2, -1, 0, 1, 2].map((d) => pub.year + d);
  let y: number | undefined;
  if (mode === "past") y = years.filter((v) => end(v) < t).pop();
  else if (mode === "started") y = years.filter((v) => start(v) <= t).pop();
  else if (mode === "current") y = years.find((v) => end(v) >= t);
  else if (mode === "coming") y = years.find((v) => start(v) > t);
  else {
    const current = years.find((v) => end(v) >= t)!;
    y = start(current) <= t || current === pub.year ? current + 1 : current;
  }
  return y === undefined ? null : [y, em < sm ? y + 1 : y];
}

function findDates(s: string, pub: Pub | null, future: boolean): Span[] {
  const spans: Span[] = [];
  const unknown: When = { from: null, to: null, estimated: false };
  const take = (
    re: RegExp,
    read: (
      m: RegExpMatchArray,
      index: number,
    ) => (When & { ignore?: boolean }) | null,
  ) => {
    for (const m of s.matchAll(re)) {
      const index = m.index!,
        end = index + m[0].length;
      if (spans.some((x) => index < x.end && end > x.index)) continue;
      const when = read(m, index);
      if (when) spans.push({ index, end, ...when });
    }
  };
  const plausible = (y: number) =>
    y >= 1850 && y <= (pub ? pub.year : 2100) + 30;
  const excluded = (index: number) =>
    CONSTRUCTION.test(s.slice(Math.max(0, index - 40), index));
  const relative = (from: number, to: number = from): When => ({
    from,
    to,
    estimated: true,
  });
  const month = pub ? pub.year * 12 + pub.month - 1 : 0;

  take(RE_RANGE, (m, index) => {
    const a = Number(m[2]),
      sep = m[3];
    let b = Number(m[4]);
    if (m[4].length === 2) {
      if (sep === "og" || sep === "til") return null;
      b += Math.floor(a / 100) * 100;
      if (b < a) b += 100;
    }
    if (
      b < a ||
      b - a > 15 ||
      (sep === "og" && b - a > 1 && !/milli/u.test(m[0]))
    )
      return null;
    if (!plausible(a) || !plausible(b)) return null;
    return excluded(index)
      ? { ...unknown, ignore: true }
      : { from: a, to: b, estimated: !!m[1] };
  });
  take(RE_YEAR, (m, index) => {
    const y = Number(m[2]);
    if (!plausible(y)) return null;
    return excluded(index)
      ? { ...unknown, ignore: true }
      : { from: y, to: y, estimated: !!m[1] };
  });
  take(RE_DECADE, (m) => {
    const d = { sjöunda: 1960, áttunda: 1970, níunda: 1980, tíunda: 1990 }[
      m[1]
    ]!;
    return relative(d, d + 9);
  });
  take(RE_MILLENNIUM, (m) =>
    m[0].startsWith("upp") ? relative(2000, 2005) : relative(1999, 2001),
  );
  take(RE_AGO, (m) => {
    const unit = m[4];
    const n1 = m[2]
      ? number(m[2])
      : ["ári", "áratug", "mánuði"].includes(unit)
        ? 1
        : NaN;
    const n2 = m[3] ? number(m[3]) : n1;
    if (!Number.isFinite(n1) || !Number.isFinite(n2)) return null;
    if (!pub) return unknown;
    const [lo, hi] = [Math.min(n1, n2), Math.max(n1, n2)];
    if (unit.startsWith("mánuð"))
      return relative(
        Math.floor((month - hi) / 12),
        Math.floor((month - lo) / 12),
      );
    const scale = unit.startsWith("áratug") ? 10 : 1;
    let from = pub.year - hi * scale,
      to = pub.year - lo * scale;
    if (near(m[1], ABOUT)) [from, to] = [from - 1, to + 1];
    else if (near(m[1], OVER)) from -= 1;
    else if (near(m[1], UNDER)) to += 1;
    return relative(from, to);
  });
  take(RE_FEW, (m) => {
    if (!pub || /mörgum/u.test(m[1])) return unknown;
    if (m[2] === "mánuðum")
      return relative(Math.floor((month - 12) / 12), pub.year);
    return m[1] === "örfáum"
      ? relative(pub.year - 3, pub.year - 1)
      : relative(pub.year - 5, pub.year - 2);
  });
  take(RE_LAST_YEAR, () => (pub ? relative(pub.year - 1) : unknown));
  take(RE_THIS_YEAR, () => (pub ? relative(pub.year) : unknown));
  take(RE_NEXT_YEARS, (m) =>
    pub
      ? relative(pub.year + 1, pub.year + (m[1] ? number(m[1]) : 3))
      : unknown,
  );
  take(RE_NEXT_YEAR, () => (pub ? relative(pub.year + 1) : unknown));
  take(RE_MONTH, (m) => {
    if (!pub) return unknown;
    const n = MONTHS.split("|").indexOf(m[1]) + 1;
    if (m[2].startsWith("síðastl"))
      return relative(n < pub.month ? pub.year : pub.year - 1);
    return relative(n > pub.month ? pub.year : pub.year + 1);
  });
  const season = (word: string, name: string) => {
    if (!pub) return unknown;
    const mode = /^(?:síðastl|síðasta|liði)/u.test(word)
      ? "past"
      : /^(?:næstkomandi|komandi)$/u.test(word)
        ? "coming"
        : word === "næsta"
          ? "next"
          : future
            ? "current"
            : "started";
    const y = seasonYear(name, mode, pub);
    return y ? relative(y[0], y[1]) : unknown;
  };
  take(RE_SEASON, (m) => season(m[1], m[2]));
  take(RE_SEASON_AFTER, (m) => season(m[2], m[1]));
  return spans.sort((a, b) => a.index - b.index);
}

function combine(spans: Span[]): When {
  const known = spans.filter((x) => x.from !== null && x.to !== null);
  if (!known.length) return { from: null, to: null, estimated: false };
  const from = Math.min(...known.map((x) => x.from!));
  const to = Math.max(...known.map((x) => x.to!));
  const distinct = known.some(
    (x) => x.from !== known[0].from || x.to !== known[0].to,
  );
  return { from, to, estimated: known.some((x) => x.estimated) || distinct };
}

const blank = (s: string, spans: Span[]) =>
  spans.reduce(
    (t, x) =>
      t.slice(0, x.index) + " ".repeat(x.end - x.index) + t.slice(x.end),
    s,
  );

// ---------------------------------------------------------------- text
const EXPAND: [RegExp, string][] = [
  [every("endurn\\.?|endurnýj\\."), "endurnýjað"],
  [every("baðh\\.|baðherb\\."), "baðherbergi"],
  [every("glugg\\."), "gluggar"],
  [every("u\\.? ?þ\\.? ?b\\.?|uþb\\.?"), "um það bil"],
  [every("c\\.a\\.?|ca\\.?|sirka|cirka|circa"), "ca"],
  [every("s\\.l\\.|sl\\.?"), "síðastliðið"],
  [every("n\\.k\\.|nk\\.?"), "næstkomandi"],
  [every("m\\.a\\.?"), "meðal annars"],
  [every("t\\.d\\.?"), "til dæmis"],
  [every("e\\.t\\.v\\.?"), "ef til vill"],
  [every("skv\\.?"), "samkvæmt"],
  [every("o\\.fl\\.?|ofl\\.?"), "og fleira"],
  [every("rafm\\.?"), "rafmagn"],
];
// Periods inside these abbreviations, numbers and ordinals ("1. hæð") do not
// end a sentence. A final period followed by a capital letter still does.
const ABBREVIATION = new RegExp(
  `${B}(?:endurn(?:ýj)?|baðh|baðherb|glugg|ca|c\\.a|u\\.\\s?þ\\.\\s?b|uþb|sl|s\\.l|nk|n\\.k|m\\.a|t\\.d|o\\.fl|ofl|o\\.s\\.frv|þ\\.e|þ\\.e\\.a\\.s|þ\\.m\\.t|þ\\.á\\.m|skv|e\\.t\\.v|ath|nr|kr|m\\.kr|millj|fm|ferm|stk|rafm|herb|svefnh|sbr|frh|o\\.þ\\.h|u\\.m\\.b)\\.`,
  "giu",
);
const DOT = "\u2024";

function maskPeriods(src: string) {
  return src
    .replace(ABBREVIATION, (hit: string, offset: number, whole: string) => {
      const inner = hit.slice(0, -1).replace(/\./gu, DOT);
      return (
        inner +
        (/^\s+\p{Lu}/u.test(whole.slice(offset + hit.length)) ? "." : DOT)
      );
    })
    .replace(/(?<=\d)\.(?=\d)/gu, DOT)
    .replace(/\.(?=\p{L})/gu, DOT) // e-mail addresses, domains, "o.fl"
    .replace(/(?<=(?<!\d)\d{1,2})\.(?=\s+\p{Ll})/gu, DOT);
}

function lowerSameLength(s: string) {
  const lower = s.toLocaleLowerCase("is");
  if (lower.length === s.length) return lower;
  let out = "";
  for (const ch of s) {
    const l = ch.toLocaleLowerCase("is");
    out += l.length === ch.length ? l : ch;
  }
  return out;
}

const normalize = (lower: string) =>
  EXPAND.reduce(
    (t, [re, to]) => t.replace(re, to),
    lower.replace(/["“”„«»]/gu, " "),
  )
    .replace(/\s+/gu, " ")
    .trim();

const claimable = (s: string) => ACTIONS.test(s) || ORIGINAL.test(s);
const signal = (s: string) =>
  claimable(s) ||
  NEGATED.test(s) ||
  CANCELLED.test(s) ||
  UNDERWAY.test(s) ||
  PLANNED.test(s) ||
  REQUIRED.test(s) ||
  RECOMMENDED.test(s) ||
  FUTURE.test(s);

function actionOf(s: string): Claim["action"] | null {
  if (PAINTS.test(s)) return "painting";
  if (REPAIRS.test(s)) return "repair";
  if (REPLACES.test(s)) return "replacement";
  return GENERICS.test(s) ? "unspecified" : null;
}

type StageCue = {
  stage: Claim["stage"] | null;
  hedged: boolean;
  inferred: boolean;
};
// Precedence: cancelled, unknown, no need, "not original", negated, underway,
// planned, required, recommended, hedged, future time, original state, done.
function stageOf(text: string): StageCue {
  const s = text.replace(NOT_ONLY, " ");
  const hedged = HEDGE.test(s);
  const cue = (stage: Claim["stage"] | null, inferred = false) => ({
    stage,
    hedged,
    inferred,
  });
  if (CANCELLED.test(s)) return cue("cancelled");
  if (UNKNOWN.test(s))
    return { stage: "unconfirmed", hedged: true, inferred: false };
  if (NO_NEED.test(s)) return cue("unconfirmed", true);
  if (NOT_ORIGINAL.test(s)) return cue("completed", true);
  if (NEGATED.test(s)) return cue("negated");
  if (UNDERWAY.test(s)) return cue("underway");
  if (PLANNED.test(s)) return cue("planned");
  if (REQUIRED.test(s)) return cue("required");
  if (RECOMMENDED.test(s)) return cue("recommended");
  if (hedged) return cue("unconfirmed");
  if (FUTURE.test(s)) return cue("planned", true);
  if (ORIGINAL.test(s)) return cue("negated", true);
  if (DONE.test(s)) return cue("completed");
  return cue(null);
}

type Mention = {
  component: Component;
  index: number;
  end: number;
  scope: Claim["scope"];
  flag?: Flag;
  locative?: boolean;
  inferred?: boolean;
};

function mentionsIn(s: string): Mention[] {
  const found: Mention[] = [];
  for (const { component, re, scope, flag } of MENTION)
    for (const m of s.matchAll(re))
      found.push({
        component,
        index: m.index!,
        end: m.index! + m[0].length,
        scope,
        flag,
      });
  // Longest match wins an overlap ("þakjárn á þaki" is a covering).
  found.sort(
    (a, b) => b.end - b.index - (a.end - a.index) || a.index - b.index,
  );
  const kept: Mention[] = [];
  for (const m of found)
    if (!kept.some((k) => m.index < k.end && m.end > k.index)) kept.push(m);
  kept.sort((a, b) => a.index - b.index);
  return kept.filter(
    (m) =>
      !(
        (m.component === "roof" || m.component === "covering") &&
        (CARPORT.test(s.slice(m.end)) ||
          CARPORT_BEFORE.test(s.slice(Math.max(0, m.index - 40), m.index)))
      ) && !(m.flag === "singular" && APPLIANCE.test(s)),
  );
}

// Drops components that only say where the work was ("gler í gluggum", "nýir
// gluggar í eldhúsi") and "að utan" when a component is named. A component
// named twice counts once, preferably where it is not just a location.
function select(found: Mention[], s: string) {
  found.forEach((m, i) => {
    const before = s.slice(Math.max(0, m.index - 40), m.index);
    const prev = found[i - 1];
    m.locative =
      LOCATIVE.test(before) ||
      (LOCATIVE_LIST.test(before) && DATIVE.test(s.slice(m.index, m.end))) ||
      (!!prev?.locative &&
        /^\s*(?:,|og|eða)\s*$/u.test(s.slice(prev.end, m.index)));
  });
  const all = found.filter((m) => {
    const same = found.filter((x) => x.component === m.component);
    return m === (same.find((x) => !x.locative) ?? same[0]);
  });
  const named = all.filter((m) => !m.locative && m.flag !== "adverbial");
  if (named.length) return { kept: named, located: false };
  const adverbial = all.filter((m) => m.flag === "adverbial");
  if (adverbial.length) return { kept: adverbial, located: false };
  return { kept: all, located: all.length > 0 };
}

function regions(s: string, ms: Mention[]): [number, number][] {
  const cuts = [0];
  for (let i = 0; i + 1 < ms.length; i++) {
    let at = ms[i + 1].index;
    for (const m of s.slice(ms[i].end, ms[i + 1].index).matchAll(SEPARATOR))
      at = ms[i].end + m.index!;
    cuts.push(at);
  }
  cuts.push(s.length);
  return ms.map((_, i) => [cuts[i], cuts[i + 1]]);
}

function scopeOf(m: Mention, s: string, all: Mention[]): Claim["scope"] {
  if (m.component === "kitchen" || m.component === "bathroom")
    return SHARED.test(s) ? "building" : "unit";
  if (m.scope === "building") return "building";
  const marks: [number, Claim["scope"]][] = [];
  for (const x of s.matchAll(BUILDING)) marks.push([x.index!, "building"]);
  for (const x of s.matchAll(UNIT)) marks.push([x.index!, "unit"]);
  for (const x of all)
    if (x.locative && (x.component === "kitchen" || x.component === "bathroom"))
      marks.push([x.index, "unit"]);
  if (!marks.length) return "unknown";
  marks.sort((a, b) => Math.abs(a[0] - m.index) - Math.abs(b[0] - m.index));
  return marks[0][1];
}

const REDACT: [RegExp, string][] = [
  [/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.\u2024-]*/gu, "[netfang]"],
  [/(?:https?:\/\/|www\.)\S+/giu, "[slóð]"],
  [/(?<!\d)\d{6}-?\d{4}(?!\d)/gu, "[kt.]"],
  [/(?<!\d)(?:\+?354[\s-]?)?\d{3}[\s-]?\d{4}(?!\d)/gu, "[sími]"],
];
const LEAD = /^(?:[\s,;:.\-–—•*▪●■]|(?:og|en|heldur|hins vegar|þá)(?=\s))+/iu;
const TRAIL = /[\s,;:\-–—]+$/u;

function excerpt(
  src: string,
  lower: string,
  start: number,
  end: number,
  focus?: RegExp,
) {
  let a = start;
  if (
    focus &&
    src.slice(start, end).replace(/\s+/gu, " ").trim().length > EVIDENCE_MAX
  ) {
    const i = lower.slice(start, end).search(focus);
    if (i > 40) {
      const space = src.indexOf(" ", start + i - 40);
      a = space >= 0 && space < start + i ? space + 1 : start + i;
    }
  }
  let t = REDACT.reduce(
    (x, [re, to]) => x.replace(re, to),
    src.slice(a, end).replace(/\s+/gu, " ").trim(),
  )
    .replace(LEAD, "")
    .replace(TRAIL, "");
  if (a > start && t) t = "…" + t;
  if (t.length > EVIDENCE_MAX)
    t =
      t
        .slice(0, EVIDENCE_MAX - 1)
        .replace(/\s+\S*$/u, "")
        .replace(TRAIL, "") + "…";
  return t || undefined;
}

// ---------------------------------------------------------------- extraction
type Header = { norm: string; start: number; end: number };
type Prior = {
  components: Component[];
  house: boolean;
  actions: string;
  start: number;
};
type Context = {
  src: string;
  lower: string;
  pub: Pub | null;
  header: Header | null;
  listy: boolean;
  question: boolean;
  separator: string;
  prior: Prior | null;
};

function analyse(
  start: number,
  end: number,
  ctx: Context,
): { claims: Claim[]; prior: Prior | null } {
  const { src, lower, pub, prior } = ctx;
  const s = normalize(lower.slice(start, end)) + (ctx.question ? " ?" : "");
  const none = { claims: [], prior };
  if (!s.trim()) return none;
  const wordCount = s.split(" ").length;
  let mentions = mentionsIn(s);
  let house = HOUSE.test(s);
  let actions = "";
  let inherited = false;
  // Ellipsis: "Þak endurnýjað, en ekki gluggar" and "ekki gluggar heldur gler"
  // borrow the previous clause's verb.
  if (
    mentions.length &&
    !claimable(s) &&
    prior?.actions &&
    wordCount <= 5 &&
    (/^(?:þó )?(?:ekki|hvorki|nema)(?![\p{L}])/u.test(s) ||
      ctx.separator === "heldur")
  ) {
    actions = prior.actions;
    inherited = true;
  }
  const cueText = actions ? `${s} ${actions}` : s;
  let cue = stageOf(cueText);
  // Ellipsis: "Skipt um þak 2015 og málað 2020" paints the same roof.
  if (
    !mentions.length &&
    !house &&
    prior &&
    cue.stage === "completed" &&
    wordCount <= 5 &&
    claimable(s)
  ) {
    if (prior.house) house = true;
    else
      mentions = prior.components.map((component) => ({
        component,
        index: 0,
        end: 0,
        scope: DEFAULT_SCOPE[component],
      }));
    inherited = true;
  }
  const header = cue.stage === null ? ctx.header : null;
  if (!claimable(cueText) && !header) return none;
  const full = header ? `${header.norm} ${cueText}` : cueText;
  const viaHeader = !!header;
  if (header) cue = stageOf(header.norm);
  const future =
    cue.stage === "planned" ||
    cue.stage === "required" ||
    cue.stage === "recommended";
  const spans = findDates(s, pub, future);
  const dated = spans.filter((x) => !x.ignore);
  if (
    header &&
    !claimable(cueText) &&
    !dated.length &&
    (!ctx.listy || DESCRIPTIVE.test(s) || wordCount > 6)
  )
    return none;
  let stage = cue.stage;
  let inferred = cue.inferred;
  if (stage === null) {
    // A work noun with a past year ("Framkvæmdir: þak 2015") reads as done.
    const latest = combine(dated).to;
    if (pub && latest !== null && latest <= pub.year && claimable(full))
      [stage, inferred] = ["completed", true];
    else stage = "unconfirmed";
  }
  // "Upprunalegir gluggar" and "óendurnýjað" deny a replacement.
  const clauseAction =
    actionOf(full) ?? (ORIGINAL.test(full) ? "replacement" : null);
  const all = mentions;
  let { kept, located } =
    inherited && !all.some((m) => m.end)
      ? { kept: all, located: false }
      : select(all, s);
  if (
    !kept.length &&
    house &&
    (clauseAction === "painting" || clauseAction === "repair" || CLAD.test(s))
  ) {
    const at = s.search(HOUSE);
    kept = [
      {
        component: "exterior",
        index: at,
        end: at,
        scope: "building",
        inferred: true,
      },
    ];
    located = false;
  }
  if (!kept.length) return none;

  const regs = kept.every((m) => m.end === 0)
    ? kept.map((): [number, number] => [0, s.length])
    : regions(s, kept);
  const regionText = regs.map(([a, b]) => s.slice(a, b));
  const flat = blank(s, spans);
  // A listed component without a verb of its own shares the clause's verb,
  // unless something else is said about it ("baðherbergi er rúmgott").
  const dropped = kept.map((m, i) => {
    if (kept.length < 2 || claimable(regionText[i])) return false;
    const [a, b] = regs[i];
    const rest = (
      flat.slice(i ? a : m.index, m.index) +
      " " +
      flat.slice(m.end, b)
    )
      .replace(PARTIAL_ALL, " ")
      .replace(FULL_ALL, " ")
      .replace(BUILDING, " ")
      .replace(UNIT, " ")
      .replace(FILLER, " ");
    return /\p{L}{2,}/u.test(rest);
  });
  const own = regs.map(([a, b]) =>
    dated.filter((x) => x.index >= a && x.index < b),
  );
  // A marker before the first component applies to all of them, except the
  // word right before it, which binds to that one ("alla glugga og gler").
  const lead = flat.slice(0, kept[0].index).replace(/\S+\s*$/u, "");
  const extentOf = (t: string) =>
    PARTIAL.test(t) ? "partial" : FULL.test(t) ? "full" : null;
  const single = kept.filter((_, i) => !dropped[i]).length === 1;
  const sayso = SAYSO.test(full);
  const claims: Claim[] = [];
  kept.forEach((m, i) => {
    if (dropped[i]) return;
    let pick = own[i];
    for (let j = i + 1; !pick.length && j < kept.length; j++)
      if (!dropped[j]) pick = own[j];
    for (let j = i - 1; !pick.length && j >= 0; j--)
      if (!dropped[j]) pick = own[j];
    const when = combine(pick);
    const [a, b] = regs[i];
    const extent: Claim["extent"] =
      m.flag === "partial"
        ? "partial"
        : (extentOf(flat.slice(a, b)) ??
          extentOf(lead) ??
          (located ? "partial" : "unknown"));
    const action: Claim["action"] =
      m.flag === "repair"
        ? "repair"
        : (actionOf(regionText[i]) ?? clauseAction ?? "unspecified");
    let claimStage = stage!;
    // A completion year after publication cannot be confirmed.
    const futureDone =
      claimStage === "completed" &&
      pub !== null &&
      when.to !== null &&
      when.to > pub.year;
    if (futureDone) claimStage = "unconfirmed";
    const stalePlan =
      claimStage === "planned" &&
      pub !== null &&
      when.to !== null &&
      when.to < pub.year;
    const confidence: Claim["confidence"] =
      claimStage === "unconfirmed" ||
      cue.hedged ||
      futureDone ||
      stalePlan ||
      m.flag === "singular" ||
      (claimStage === "completed" &&
        action === "unspecified" &&
        when.from === null)
        ? "low"
        : !inferred &&
            !viaHeader &&
            !inherited &&
            !located &&
            !m.inferred &&
            single &&
            !sayso &&
            action !== "unspecified" &&
            (claimStage !== "completed" ||
              (when.from !== null && !when.estimated))
          ? "high"
          : "medium";
    let evidence = excerpt(
      src,
      lower,
      inherited && prior ? prior.start : start,
      end,
      FOCUS[m.component],
    );
    if (viaHeader && evidence) {
      const label = src
        .slice(header!.start, header!.end)
        .replace(/\s+/gu, " ")
        .trim();
      if (label.length + evidence.length + 2 <= EVIDENCE_MAX)
        evidence = `${label}: ${evidence}`;
    }
    claims.push({
      component: m.component,
      action,
      scope: scopeOf(m, s, all),
      stage: claimStage,
      extent,
      ...when,
      confidence,
      verified: false,
      ...(evidence ? { evidence } : {}),
    });
  });
  const phrases = [...cueText.matchAll(ACTION_PHRASES)]
    .map((m) => m[0])
    .join(" ");
  return {
    claims,
    prior: {
      components: kept.map((m) => m.component),
      house,
      actions: phrases,
      start,
    },
  };
}

function* sentences(mask: string) {
  const boundary = /\n[^\S\n]*\n\s*|[\n.!?;•▪●■|]+|\s[–—-]\s(?!\d)|\s\*\s/gu;
  let start = 0,
    paragraph = false,
    bullet = false;
  for (const m of mask.matchAll(boundary)) {
    yield {
      start,
      end: m.index!,
      paragraph,
      bullet,
      question: m[0].includes("?"),
    };
    paragraph = /\n[^\S\n]*\n/u.test(m[0]);
    bullet = /[•▪●■*–—-]/u.test(m[0]);
    start = m.index! + m[0].length;
  }
  yield { start, end: mask.length, paragraph, bullet, question: false };
}

// Splits at ", " and " og " but keeps a part without its own verb with the
// previous one, so "Þak og gluggar endurnýjaðir 2015" stays one clause. Parts
// with no verb, component or date ("hafið samband við ...") at either end of
// a clause are left out, which keeps the evidence excerpt to the point.
function clauses(
  ctx: { mask: string; lower: string },
  start: number,
  end: number,
) {
  const out: [number, number][] = [];
  let current: [number, number] | null = null,
    live = false,
    relevant = false;
  const cut = /\s*(?:(?<!\d),|,(?!\d))\s*(?:og\s+)?|\s+og\s+/giu;
  let from = start;
  const parts: [number, number][] = [];
  for (const m of ctx.mask.slice(start, end).matchAll(cut)) {
    parts.push([from, start + m.index!]);
    from = start + m.index! + m[0].length;
  }
  parts.push([from, end]);
  for (const [a, b] of parts) {
    const n = normalize(ctx.lower.slice(a, b));
    const has = signal(n);
    const useful =
      has || mentionsIn(n).length > 0 || findDates(n, null, false).length > 0;
    if (current && live && has) {
      out.push(current);
      [current, live, relevant] = [[a, b], has, useful];
    } else if (current && relevant) {
      if (useful) current = [current[0], b];
      live ||= has;
    } else [current, live, relevant] = [[a, b], has, useful];
  }
  if (current && relevant) out.push(current);
  return out;
}

const HARD =
  /\s*,?\s+(?:(?<!(?:meira|minna|fyrr|síðar|seinna|frekar|fremur|betur|fleiri|færri|eldri|yngri|lengur|annað|rúmlega|öðruvísi|nýrri|eldra|síður)\s+)en|hins vegar|heldur)\s+/giu;

export function extractRenovations(
  text: string,
  publishedAt: string | null,
): Claim[] {
  const time = publishedAt ? Date.parse(publishedAt) : NaN;
  const pub = Number.isFinite(time)
    ? {
        year: new Date(time).getUTCFullYear(),
        month: new Date(time).getUTCMonth() + 1,
      }
    : null;
  const src = (text ?? "").normalize("NFC");
  const lower = lowerSameLength(src);
  const mask = maskPeriods(src);
  const claims: Claim[] = [];
  const seen = new Set<string>();
  let header: Header | null = null;
  for (const sentence of sentences(mask)) {
    if (sentence.paragraph) header = null;
    const raw = src.slice(sentence.start, sentence.end);
    if (!raw.trim()) continue;
    const bulleted = sentence.bullet || /^\s*[-–—*]\s/u.test(raw);
    let start = sentence.start,
      inline = false;
    const colon = mask
      .slice(sentence.start, sentence.end)
      .search(/(?<!\d):(?!\d)/u);
    if (colon >= 0) {
      const head = normalize(
        lower.slice(sentence.start, sentence.start + colon),
      );
      if (head.length <= 60 && signal(head) && !mentionsIn(head).length) {
        header = {
          norm: head,
          start: sentence.start,
          end: sentence.start + colon,
        };
        start = sentence.start + colon + 1;
        inline = true;
        if (!src.slice(start, sentence.end).trim()) continue;
      }
    } else if (header && !bulleted && sentence.end - sentence.start > 80)
      header = null;
    let prior: Prior | null = null;
    const hard: [number, number, string][] = [];
    let from = start,
      separator = "";
    for (const m of mask.slice(start, sentence.end).matchAll(HARD)) {
      hard.push([from, start + m.index!, separator]);
      separator = m[0].trim().replace(/^,\s*/u, "").toLocaleLowerCase("is");
      from = start + m.index! + m[0].length;
    }
    hard.push([from, sentence.end, separator]);
    for (const [a, b, sep] of hard) {
      clauses({ mask, lower }, a, b).forEach(([ca, cb], i) => {
        const result = analyse(ca, cb, {
          src,
          lower,
          pub,
          header,
          listy: bulleted || inline,
          question: sentence.question,
          separator: i === 0 ? sep : "",
          prior,
        });
        prior = result.claims.length ? result.prior : prior;
        for (const c of result.claims) {
          const key = [
            c.component,
            c.action,
            c.stage,
            c.scope,
            c.extent,
            c.from,
            c.to,
            c.estimated,
          ].join("|");
          if (seen.has(key)) continue;
          seen.add(key);
          claims.push(c);
        }
      });
    }
  }
  return claims;
}

// Avoid re-adding identical claims on repeated snapshots. Keep disagreements.
// The evidence excerpt is not part of the identity.
export function recordClaims(
  previous: Renovation[] = [],
  incoming: Claim[] = [],
  observedAt: string,
) {
  const key = (c: Claim) =>
    [
      c.component,
      c.action,
      c.stage,
      c.scope,
      c.extent,
      c.from,
      c.to,
      c.estimated,
      c.verified,
    ].join("|");
  const seen = new Set(previous.map(key));
  const out = [...previous];
  for (const claim of incoming) {
    if (seen.has(key(claim))) continue;
    seen.add(key(claim));
    // The listing snapshot is public (/til-solu); text excerpts from
    // advertisements stay out of it. The database keeps evidence for review.
    const { evidence: _evidence, ...fact } = claim;
    out.push({ ...fact, discoveredAt: observedAt });
  }
  return out;
}
