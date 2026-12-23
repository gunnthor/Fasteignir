// The user's own estimate of a property on Mínar eignir (§8.4, §18; D40):
// the same estimate as /verdmat and /eign, computed with the user's
// corrections of the register facts (0015) and without the comparables they
// left out (0023), plus their own scenario assumptions shown apart. Private:
// computed per request for the signed-in owner, never stored in the shared
// valuation history.
import type pg from "pg";
import { findProperty, type PropertyRecord } from "../properties";
import {
  estimateForUnit,
  topComparables,
  type UnitEstimate,
} from "../property-overview";
import { getProperties } from "../server";
import {
  assumptionTotal,
  emptyInputs,
  validInputs,
  type ValuationInputs,
} from "../valuation-inputs";
import type { Corrections } from "./records";

export function correctedUnit(
  unit: PropertyRecord,
  c: Corrections,
): PropertyRecord {
  return {
    ...unit,
    area: c.area_m2 ?? unit.area,
    rooms: c.rooms ?? unit.rooms,
    built: c.built_year ?? unit.built,
    type: c.property_type ?? unit.type,
    // A corrected area replaces a bundle contract's (D20).
    bundle: c.area_m2 ? false : unit.bundle,
  };
}

export const hasCorrections = (c: Corrections) =>
  c.area_m2 !== undefined ||
  c.rooms !== undefined ||
  c.built_year !== undefined ||
  c.property_type !== undefined;

export type PersonalEstimate = {
  // Changed from the shared estimate: corrections or exclusions apply.
  personal: boolean;
  estimate: UnitEstimate;
  // Comparables of this estimate, heaviest first (key as /verdmat uses).
  comparables: {
    key: string;
    address: string;
    date: string;
    price: number;
    area: number;
    weight: number;
  }[];
  // Saved exclusions with an address where the register knows one.
  excluded: { key: string; address: string | null }[];
  assumptions: number;
};

// Null when the property is not in the register's index (no fastanúmer or
// no sale).
export async function personalEstimate(
  fastnum: string | null,
  corrections: Corrections,
  inputs: ValuationInputs,
  asOf: string,
): Promise<PersonalEstimate | null> {
  if (!fastnum) return null;
  let index: PropertyRecord[];
  try {
    index = await getProperties();
  } catch {
    return null;
  }
  const unit = findProperty(index, fastnum);
  if (!unit) return null;
  const exclude = new Set(inputs.exclude);
  const estimate = await estimateForUnit(
    correctedUnit(unit, corrections),
    asOf,
    exclude,
  );
  const comparables = estimate.result
    ? topComparables(estimate.result, 15).map((c) => ({
        // comparableKey (lib/analytics.ts), as /verdmat excludes them.
        key: c.propertyId || c.id,
        address: c.address,
        date: c.date,
        price: c.price,
        area: c.area,
        weight: c.weight,
      }))
    : [];
  return {
    personal: hasCorrections(corrections) || exclude.size > 0,
    estimate,
    comparables,
    excluded: inputs.exclude.map((key) => ({
      key,
      address: /^\d{7}$/u.test(key)
        ? (findProperty(index, key)?.address ?? null)
        : null,
    })),
    assumptions: assumptionTotal(inputs.assumptions),
  };
}

export function readInputs(raw: unknown): ValuationInputs {
  try {
    return validInputs(raw);
  } catch {
    return emptyInputs();
  }
}

// Replaces one part (exclusions or assumptions) and keeps the other.
export async function saveValuationInputs(
  db: pg.Pool,
  userId: number,
  userPropertyId: number,
  patch: Partial<ValuationInputs>,
) {
  const current = await db.query<{ valuation_inputs: unknown }>(
    "SELECT valuation_inputs FROM app.user_properties WHERE user_property_id = $1 AND user_id = $2",
    [userPropertyId, userId],
  );
  if (!current.rowCount) throw Error("Eignin fannst ekki á þínum lista.");
  const v = validInputs({
    ...readInputs(current.rows[0].valuation_inputs),
    ...patch,
  });
  await db.query(
    "UPDATE app.user_properties SET valuation_inputs = $3::jsonb, updated_at = now() WHERE user_property_id = $1 AND user_id = $2",
    [userPropertyId, userId, JSON.stringify(v)],
  );
  return v;
}
