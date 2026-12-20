// Which postcodes the database tracks. The registers and listing sources cover
// the whole country; rows outside the scope are left out at import, which keeps
// the jobs' memory and the database small.
//
// Default: 101–271 without 230–269 (Suðurnes), that is Reykjavík, Seltjarnarnes,
// Vogar (190–191), Kópavogur, Garðabær, Hafnarfjörður and Mosfellsbær (270–271).
// Override with FASTEIGN_POSTCODES, e.g. "101-229,270-276", or "all".
export const DEFAULT_POSTCODE_SCOPE = "101-229,270-271";

export type PostcodeScope = {
  spec: string;
  has: (postcode: string | null | undefined) => boolean;
};

export function parseScope(spec: string): PostcodeScope {
  const s = spec.replace(/\s+/gu, "");
  if (s === "all") return { spec: "all", has: () => true };
  const ranges = s.split(",").map((part) => {
    const m = /^(\d{3})(?:-(\d{3}))?$/u.exec(part);
    if (!m)
      throw Error(`Ógilt póstnúmerabil: "${part}" (dæmi: 101-229,270-271)`);
    const lo = Number(m[1]);
    const hi = Number(m[2] ?? m[1]);
    if (hi < lo) throw Error(`Ógilt póstnúmerabil: "${part}"`);
    return [lo, hi] as const;
  });
  return {
    spec: s,
    has(postcode) {
      const p = (postcode ?? "").trim();
      if (!/^\d{3}$/u.test(p)) return false; // unknown postcode: not tracked
      const n = Number(p);
      return ranges.some(([lo, hi]) => n >= lo && n <= hi);
    },
  };
}

export function postcodeScope(
  env: string | undefined = process.env.FASTEIGN_POSTCODES,
): PostcodeScope {
  return parseScope(env?.trim() || DEFAULT_POSTCODE_SCOPE);
}

// Watermark recording the scope a source was last loaded with: when it
// differs, the same source file is loaded again instead of being skipped.
export const SCOPE_WATERMARK = "postcode_scope";
