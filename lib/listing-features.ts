// Features stated in an advertisement's description (§15 "Elevator, Garage,
// Balcony, Garden, Parking"). The advertisement page's own feature list is
// short and often incomplete (svalir is ticked on ~2 % of pages, but most
// descriptions of flats mention them), so the description is read too.
// Deterministic word rules, no model: a feature counts when its noun appears
// in a sentence and is not negated ("engar svalir", "Lyfta: nei") or only a
// possibility ("möguleiki á svölum", "bílskúrsréttur"). Only the labels are
// stored, never text. Labels match the page's own (FEATURES in
// lib/listing-search.ts), so a filter can use both lists.
//
// Raise DESCRIBED_VERSION when the rules change: the listing_details job
// re-reads every stored description whose version is older.
export const DESCRIBED_VERSION = 1;

export type DescribedFeature =
  "Svalir" | "Garður" | "Lyfta" | "Bílskúr" | "Bílastæði";

const L = "\\p{L}";
const whole = (s: string) => new RegExp(`^(?:${s})$`, "u");

// Word forms, matched against one lower-cased word at a time.
const WORDS: [DescribedFeature, RegExp][] = [
  // svalir, suðursvalir, þaksvalir, svölunum … (not "Svala", a name, or
  // "svalagangur", an access balcony).
  ["Svalir", whole(`${L}*(?:svalir|svalirnar|svalanna|svölum|svölunum)`)],
  // garður, garði, garðinn, bakgarð, inngarður, sérgarði … Place names and
  // public parks have other prefixes (Ásgarði, Hljómskálagarðinum).
  [
    "Garður",
    whole(
      `(?:bak|fram|inn|sér|einka|skjól|suður|vestur|austur|norður)?garð(?:ur|i|inn|inum|urinn|s|sins)?`,
    ),
  ],
  [
    "Lyfta",
    whole(
      `lyft(?:a|u|an|una|unni|unnar|ur|um)|lyftuhús(?:i|ið|inu)?|lyftublokk(?:in|inni)?`,
    ),
  ],
  // bílskúr, tvöfaldur bílskúr, bílskúrnum; not bílskúrsréttur or
  // bílskúrshurð, and not the plural ("44 bílskúrum fyrir 86 íbúðir").
  ["Bílskúr", whole(`bílskúr(?:inn|num|s|sins)?`)],
  // Own parking: a carport or a reserved space. A garage hall alone
  // ("lyftuhús með bílakjallara") does not say the flat has a space in it.
  [
    "Bílastæði",
    // (not "sérstæður bílskúr", a detached garage)
    whole(
      `bílskýli(?:s|nu|ð)?|(?:sér|einka)bílastæð(?:i|is|ið|inu)|einkastæð(?:i|is|ið|inu)|sérstæði`,
    ),
  ],
];
// A space ("stæði", "bílastæði") counts when it is in a garage hall or
// marked as the property's.
// Singular only: "183 bílastæðum í samnýttri bílageymslu" is the project's.
const SPACE = whole(`(?:bíla)?stæð(?:i|is|ið|inu)`);
const SPACE_BEFORE = whole(`merkt|merktu|merkta|sérmerkt|eigið|fylgir|fylgja`);
// Street or shared parking: "næg bílastæði", "gjaldskyld bílastæði".
const SPACE_PUBLIC = whole(`næg|nóg|gjaldskyld${L}*|almenn${L}*|gesta${L}*`);
const SPACE_AFTER = whole(
  `bílageymslu|bílakjallara|bílskýli|bílahúsi|bílastæðahúsi|bílgeymslu|fylgir|fylgja`,
);

// "engar svalir", "án lyftu", "ekki bílskúr".
const NEGATION = whole(
  `engin|enginn|engar|engan|enga|engri|engum|ekki|án|ekkert`,
);
// "Svalir: nei", "Lyfta: engin", "lyfta er ekki".
const NEGATION_AFTER = whole(`nei|engin|enginn|engar|ekki`);
// Something that could be built or added, not something that is there.
const POSSIBILITY = whole(
  `möguleik${L}*|heimild${L}*|leyfi|byggingarrétt${L}*|byggja|bæta|gert`,
);

export function describedFeatures(
  text: string | null | undefined,
): DescribedFeature[] {
  if (!text) return [];
  const found = new Set<DescribedFeature>();
  // Sentences, list items and lines are judged on their own.
  for (const sentence of text.split(/[.!?\n•*;]+/u)) {
    const raw = sentence.match(/[\p{L}\p{N}:]+/gu) ?? [];
    const words = raw.map((w) => w.replace(/:$/u, "").toLocaleLowerCase("is"));
    words.forEach((w, i) => {
      let feature: DescribedFeature | undefined = WORDS.find(([, re]) =>
        re.test(w),
      )?.[0];
      if (!feature && SPACE.test(w)) {
        const before = words.slice(Math.max(0, i - 2), i);
        const after = words.slice(i + 1, i + 4);
        if (
          !before.some((x) => SPACE_PUBLIC.test(x)) &&
          (before.some((x) => SPACE_BEFORE.test(x)) ||
            after.some((x) => SPACE_AFTER.test(x)))
        )
          feature = "Bílastæði";
      }
      if (!feature || found.has(feature)) return;
      // Garður capitalised mid-sentence is a place (the town of Garður).
      if (
        feature === "Garður" &&
        i > 0 &&
        /^\p{Lu}\p{Ll}/u.test(raw[i]) &&
        !raw[i - 1].endsWith(":")
      )
        return;
      const before = words.slice(Math.max(0, i - 2), i);
      if (before.some((x) => NEGATION.test(x))) return;
      const next = words.slice(i + 1, i + 3);
      if (
        NEGATION_AFTER.test(next[0] ?? "") ||
        (/^(er|eru)$/u.test(next[0] ?? "") &&
          NEGATION_AFTER.test(next[1] ?? ""))
      )
        return;
      if (words.slice(Math.max(0, i - 7), i).some((x) => POSSIBILITY.test(x)))
        return;
      found.add(feature);
    });
  }
  return [...found];
}
