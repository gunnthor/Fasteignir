// One estimate, the way every page and job makes it (D42): the comparable
// sales (lib/analytics.ts) — with the fasteignamat adjustment when the
// unit's assessment is known and the model carries assessment levels —
// combined with the forest (blend.ts). Pure; callers load the sales, index,
// model and the unit's assessment and floor.
import { estimate, type Subject, type TimeIndex } from "../analytics";
import type { Sale } from "../types";
import { assessmentAdjuster, floorFromUnitCode } from "./assessment";
import { blendEstimate, type Blended } from "./blend";
import { isForest, type ForestSubject } from "./forest";
import type { Point } from "./gbm";
import type { StoredModel } from "./model-store";

export type ValuationSubject = Subject &
  Pick<ForestSubject, "assessment" | "previousAssessment" | "floor">;

export function valueUnit(
  rows: Sale[],
  subject: ValuationSubject,
  asOf: string,
  {
    model,
    timeIndex,
    point,
    lookback,
    exclude,
  }: {
    model: StoredModel | null;
    timeIndex: TimeIndex | undefined;
    point: Point;
    lookback?: number;
    exclude?: ReadonlySet<string>;
  },
): Blended {
  const levels =
    model && isForest(model.model) ? model.model.assessed?.levels : undefined;
  const adjuster =
    levels && timeIndex ? assessmentAdjuster(levels, timeIndex, subject) : null;
  return blendEstimate(
    estimate(rows, subject, asOf, {
      lookback,
      timeIndex,
      exclude,
      assessmentFactor: adjuster ?? undefined,
    }),
    subject,
    { model, timeIndex, point, asOf },
  );
}

// The point and floor of a property: from its own sales in the file, else
// from its index record (a home from the Reykjavík register has no sales,
// D44: its staðfang's point and its unit code's floor).
export function unitFacts(
  rows: Sale[],
  propertyId: string | null | undefined,
  record?: { point?: [number, number]; unitCode?: string } | null,
): { point: Point; floor: number | null } {
  const facts = unitFromSales(rows, propertyId);
  return {
    point:
      facts.point ??
      (record?.point ? { lon: record.point[0], lat: record.point[1] } : null),
    floor: facts.floor ?? floorFromUnitCode(record?.unitCode),
  };
}

// The staðfang point and floor of a property from the sales file (its own
// sales carry them); nulls when it never sold. The newest sale wins.
export function unitFromSales(
  rows: Sale[],
  propertyId?: string | null,
): { point: Point; floor: number | null } {
  let point: Point = null,
    floor: number | null = null,
    latest = "";
  if (!propertyId) return { point, floor };
  for (const s of rows) {
    if (s.propertyId !== propertyId || s.date < latest) continue;
    latest = s.date;
    if (s.coordinates) point = { lon: s.coordinates[0], lat: s.coordinates[1] };
    floor = floorFromUnitCode(s.unitCode) ?? floor;
  }
  return { point, floor };
}
