import { open } from "node:fs/promises";
import { ACTION, COMPONENT, SCOPE, STAGE, extractRenovations, type Claim } from "./listing-renovations";
import type { FetchResult, ListingProvider, ProviderListing } from "./listing-types";
import { validateListing } from "./listing-validate";

// The operator supplies an authorized full snapshot on disk. No HTTP upload,
// file URL or remote download. Never include source text in logs or exceptions.
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_ROWS = 5000;

function timestamp(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return null;
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return null;
  const canonical = new Date(t).toISOString();
  const normalized = value.includes(".") ? value : value.replace(/Z$/, ".000Z");
  return canonical === normalized ? canonical : null;
}

function review(raw: unknown, year: number): Claim | null {
  if (!raw || typeof raw !== "object") return null;
  const { component, scope, stage, action, extent, from, to } = raw as Claim;
  const known = (dictionary: object, key: unknown) =>
    typeof key === "string" && Object.hasOwn(dictionary, key);
  if (!known(COMPONENT, component) || !known(SCOPE, scope) ||
      !known(STAGE, stage) || !known(ACTION, action) ||
      !["full", "partial", "unknown"].includes(extent)) return null;
  if (from !== null || to !== null) {
    if (from === null || to === null || !Number.isInteger(from) || !Number.isInteger(to) ||
      from < 1700 || to < from || to > year + (stage === "completed" ? 0 : 30)) return null;
  }
  return {component, scope, stage, action, extent, from, to, estimated: from !== to, verified: true, confidence: "high"};
}

export function parseManualSnapshot(raw: unknown, fetchedAt: string): FetchResult {
  const fail = (error: string): FetchResult => ({ ok: false, error, fetchedAt });
  const source = raw as Record<string, unknown> | null;
  const observedAt = timestamp(source?.observedAt);
  if (!observedAt || observedAt > fetchedAt)
    return fail("Athugaðu dagsetningu gagnanna (observedAt).");
  const rows = source?.listings;
  if (source?.complete !== true || !Array.isArray(rows) || rows.length < 1 ||
      rows.length > MAX_ROWS || rows.length !== source.count)
    return fail("Vantar heildarskrá eða fjöldi auglýsinga stenst ekki.");
  const listings: ProviderListing[] = [];
  const claims = new Map<string, Claim[]>();
  const contracts = new Map<string, string>();
  for (const [index, r] of rows.entries()) {
    const bad = (field: string) => fail(`Ógild færsla nr. ${index+1} (${field}).`);
    const value = validateListing(r);
    if (!value.ok) return bad(value.reason);
    const l = value.listing;
    if (claims.has(l.providerId)) return bad("providerId");
    if (l.status !== r.status || r.fixture || r.image != null) return bad("status/fixture/image");
    for (const key of ["price","size","type","rooms","bedrooms","built","fastnum","location","openHouse"] as const)
      if (r[key] != null && l[key] == null) return bad(key);
    if (r.address.postcode != null && !l.address.postcode) return bad("postcode");
    if (r.contractId != null) {
      if (l.status !== "sold" || !l.fastnum || typeof r.contractId !== "string" ||
          !/^\d{1,20}$/.test(r.contractId)) return bad("contractId");
      contracts.set(l.providerId, r.contractId);
    }
    if (r.publishedAt != null && (!timestamp(r.publishedAt) || !l.publishedAt || l.publishedAt > observedAt))
      return bad("publishedAt");
    const description = r.description ?? "", reviews = r.reviews ?? [];
    if (typeof description !== "string" || description.length > 20_000 ||
        !Array.isArray(reviews) || reviews.length > 50) return bad("description/reviews");
    const extracted = extractRenovations(description, l.publishedAt ?? null);
    if (extracted.length > 100) return bad("description");
    for (const item of reviews) {
      const verified = review(item, Number(observedAt.slice(0,4)));
      if (!verified) return bad("reviews");
      extracted.push(verified);
    }
    claims.set(l.providerId, extracted);
    listings.push(l);
  }
  return {ok:true, fetchedAt, observedAt, listings, claims, contracts, rejected:0};
}

export const manualProvider: ListingProvider = {
  info: {
    id: "manual",
    name: "Handvirkur innlestur",
    attribution: process.env.LISTINGS_MANUAL_ATTRIBUTION || "Handvirkur innlestur",
    homepage: "",
    expectedIntervalHours: 24,
    fixture: false,
    retainHistory: true,
  },
  configured: () => Boolean(process.env.LISTINGS_MANUAL_FILE && process.env.LISTINGS_MANUAL_LICENSED === "1"),
  async fetch() {
    const fetchedAt = new Date().toISOString();
    if (!manualProvider.configured()) return {ok:false, fetchedAt, error:"Handvirkur innlestur er óvirkur."};
    try {
      const file = await open(process.env.LISTINGS_MANUAL_FILE!, "r");
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > MAX_BYTES) throw Error();
        const bytes = await file.readFile();
        if (bytes.length !== stat.size) throw Error();
        const json = new TextDecoder("utf-8", {fatal:true}).decode(bytes);
        return parseManualSnapshot(JSON.parse(json), fetchedAt);
      } finally {
        await file.close();
      }
    } catch {
      return { ok:false, fetchedAt, error:"Gat ekki lesið auglýsingaskrá. Athugaðu skráarsnið og stærð." };
    }
  },
};
