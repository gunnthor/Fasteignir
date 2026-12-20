// Icelandic address normalization and parsing for matching across sources.
// Pure and isomorphic. Never uses \w or \b: they are ASCII-only in JavaScript
// and would split words at Icelandic letters (þ, æ, ð, ö, á ...).

// Every dash-like character a source might use between house numbers.
const DASHES = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D-]/gu;

export function normalizeSpace(s: string) {
  return s.normalize("NFC").replace(/\s+/gu, " ").trim();
}

// Lowercase street key: Icelandic letters kept (they distinguish streets),
// punctuation removed, whitespace collapsed.
export function streetKey(street: string) {
  return normalizeSpace(street)
    .toLocaleLowerCase("is")
    .replace(/[.,;:()"'`´]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function addressKey(
  street: string,
  number: number | null,
  letter?: string | null,
) {
  const s = streetKey(street);
  if (number === null) return s;
  return `${s} ${number}${letter ? letter.toLocaleLowerCase("is") : ""}`;
}

export type ParsedAddress = {
  street: string;
  streetKey: string;
  number: number | null;
  // Last number of a range such as "5-7" or "10–14".
  numberTo: number | null;
  letter: string | null;
  // Unit designation, normalized to the source digits ("0201", "201").
  unit: string | null;
  postcode: string | null;
  town: string | null;
  // Lowercase key of street + first number + letter.
  key: string;
};

const UNIT_WORDS =
  "íbúð|íb\\.?|ibud|íbúðar|eining|merking|nr\\.?|rými|fastanr\\.?";

// Parses free-text Icelandic addresses, e.g.
//   "Búðagerði 5", "Búðagerði 5-7", "Búðagerði 5–7", "BÚÐAGERÐI 5a",
//   "Búðagerði 5, 108 Reykjavík", "Búðagerði 5, íbúð 0201", "Búðagerði 5 (0201)".
// Advertisement headings carry more ("Breiðhöfði 15 (202)", "Borgartún 24B 207",
// "Laugavegur 170 íb313 Heklureitur", "Vaðstígur 5 einbýlishús"); when the
// strict reading fails or looks wrong, a lenient one takes the leading street
// and number and looks for a unit designation in the rest.
export function parseAddress(input: string): ParsedAddress | null {
  const strict = parseStrict(input);
  const suspicious =
    !strict ||
    /\d/u.test(strict.street) ||
    (strict.numberTo !== null &&
      (strict.numberTo - (strict.number ?? 0) > 40 || /-\s*0\d/u.test(input)));
  if (!suspicious) return strict;
  return (
    parseLenient(input) ??
    (strict && !/\d/u.test(strict.street) ? strict : null)
  );
}

function parseLenient(input: string): ParsedAddress | null {
  const s = normalizeSpace(input).replace(DASHES, "-");
  // Street words (no digits, no dash), a house number, and a single letter
  // only when it stands alone ("1B Endi", "14A"; not "8 HMS").
  const m =
    /^([\p{L}][\p{L}.' ]*?[\p{L}.])\s*(\d{1,4})(?:\s*([\p{L}])(?![\p{L}]))?(.*)$/u.exec(
      s,
    );
  if (!m) return null;
  const street = normalizeSpace(m[1]);
  const number = Number(m[2]);
  if (!(number > 0)) return null;
  const letter = m[3] ? m[3].toLocaleUpperCase("is") : null;
  let rest = m[4] ?? "";
  let postcode: string | null = null;
  let town: string | null = null;
  const pc = /,\s*(\d{3})\s+([\p{L}][\p{L} .-]*)$/u.exec(rest);
  if (pc) {
    postcode = pc[1];
    town = normalizeSpace(pc[2]) || null;
    rest = rest.slice(0, pc.index);
  }
  let unit: string | null = null;
  const unitPatterns = [
    new RegExp(
      `(?:^|[^\\p{L}])(?:${UNIT_WORDS}|íbúð)\\s*(\\d{2,4})(?!\\d)`,
      "iu",
    ),
    /\(\s*(\d{2,4})\s*\)/u,
    /^\s*[-,]?\s*(\d{2,4})(?!\d)/u,
    /(?:^|\s)(?:þakíbúð|penthouse)\s*(\d{2,4})(?!\d)/iu,
  ];
  for (const re of unitPatterns) {
    const u = re.exec(rest);
    if (u) {
      unit = u[1];
      break;
    }
  }
  return {
    street,
    streetKey: streetKey(street),
    number,
    numberTo: null,
    letter,
    unit,
    postcode,
    town,
    key: addressKey(street, number, letter),
  };
}

function parseStrict(input: string): ParsedAddress | null {
  let s = normalizeSpace(input).replace(DASHES, "-");
  if (!s) return null;
  let postcode: string | null = null;
  let town: string | null = null;
  let unit: string | null = null;

  // "108 Reykjavík" anywhere after the street part.
  const pc = /(?:^|[,\s])(\d{3})\s+([\p{L}][\p{L} .-]*)$/u.exec(s);
  if (pc && pc.index > 0) {
    postcode = pc[1];
    town = normalizeSpace(pc[2]).replace(/[.,]$/u, "") || null;
    s = s.slice(0, pc.index).trim();
  } else {
    const onlyPc = /(?:^|[,\s])(\d{3})$/u.exec(s);
    if (
      onlyPc &&
      onlyPc.index > 0 &&
      /[\p{L}]/u.test(s.slice(0, onlyPc.index))
    ) {
      // "Búðagerði 5, 108": only accept after a comma, else 108 could be a number.
      if (
        s
          .slice(0, onlyPc.index + 1)
          .trimEnd()
          .endsWith(",") ||
        /,\s*\d{3}$/u.test(s)
      ) {
        postcode = onlyPc[1];
        s = s.slice(0, onlyPc.index).trim();
      }
    }
  }
  s = s.replace(/[,\s]+$/u, "");

  // Unit designations: "íbúð 0201", "íb. 201", "(0201)", ", 0201".
  const unitWord = new RegExp(
    `[,\\s]+(?:${UNIT_WORDS})\\s*([0-9]{2,4}|[0-9]{2}-[0-9]{2,4})\\s*$`,
    "iu",
  ).exec(s);
  if (unitWord) {
    unit = unitWord[1].replace("-", "");
    s = s.slice(0, unitWord.index).trim();
  } else {
    const paren = /\s*\(\s*([0-9]{4}|[0-9]{2}-[0-9]{4})\s*\)\s*$/u.exec(s);
    if (paren) {
      unit = paren[1].replace("-", "");
      s = s.slice(0, paren.index).trim();
    } else {
      const trailing = /,\s*([0-9]{4})\s*$/u.exec(s);
      if (trailing) {
        unit = trailing[1];
        s = s.slice(0, trailing.index).trim();
      }
    }
  }
  s = s.replace(/[,\s]+$/u, "");

  // Street name followed by number, optional letter and optional range.
  const m =
    /^(.*?[\p{L}.])\s*(\d{1,4})\s*([\p{L}])?(?:\s*-\s*(\d{1,4})\s*([\p{L}])?)?$/u.exec(
      s,
    );
  if (!m) {
    if (!/\d/u.test(s) && /[\p{L}]/u.test(s))
      return {
        street: s,
        streetKey: streetKey(s),
        number: null,
        numberTo: null,
        letter: null,
        unit,
        postcode,
        town,
        key: streetKey(s),
      };
    return null;
  }
  const street = normalizeSpace(m[1]);
  const number = Number(m[2]);
  const letter = m[3] ? m[3].toLocaleUpperCase("is") : null;
  const numberTo = m[4] ? Number(m[4]) : null;
  if (!Number.isFinite(number) || number <= 0) return null;
  return {
    street,
    streetKey: streetKey(street),
    number,
    numberTo: numberTo !== null && numberTo > number ? numberTo : null,
    letter,
    unit,
    postcode,
    town,
    key: addressKey(street, number, letter),
  };
}

// House numbers covered by a range. Icelandic streets number each side
// separately, so "5-7" is 5 and 7 and "10-14" is 10, 12 and 14. A range with
// mixed parity ("5-8") is ambiguous; it returns only the end points.
export function expandRange(from: number, to: number | null): number[] {
  if (to === null || to <= from) return [from];
  if (to - from > 40) return [from, to];
  if ((to - from) % 2 === 0) {
    const out: number[] = [];
    for (let n = from; n <= to; n += 2) out.push(n);
    return out;
  }
  return [from, to];
}

// Keys a parsed address can match: the address itself and every number of a range.
export function candidateKeys(p: ParsedAddress): string[] {
  if (p.number === null) return [p.streetKey];
  const keys = expandRange(p.number, p.numberTo).map((n) =>
    addressKey(p.street, n, n === p.number ? p.letter : null),
  );
  return [...new Set(keys)];
}

// Unit designation in listings ("0201": floor 02, position 01) against the
// last four digits of a six-digit FEPILOG (matshluti + floor + position).
export function unitMatchesFepilog(
  unit: string | null,
  fepilog: string | null,
) {
  if (!unit || !fepilog || !/^\d{6}$/u.test(fepilog)) return false;
  const u = unit.replace(/\D/gu, "");
  if (u.length === 4) return fepilog.slice(2) === u;
  if (u.length === 6) return fepilog === u;
  // "201": floor 2, position 01.
  if (u.length === 3) return fepilog.slice(2) === `0${u}`;
  return false;
}
