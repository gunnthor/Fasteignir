import { NextRequest, NextResponse } from "next/server";
import {
  parseExclude,
  sensitivity,
  LOOKBACKS,
  DEFAULT_LOOKBACK,
  type Estimate,
  type Subject,
} from "@/lib/analytics";
import backtest from "@/data/evaluation/comparables.json";
import adjusted from "@/data/evaluation/time-adjustment.json";
import blended from "@/data/evaluation/ensemble.json";
import { timeIndexFor } from "@/lib/index-series";
import type { Assessment } from "@/lib/valuation/assessment";
import {
  assessmentFor,
  enteredAssessmentYear,
} from "@/lib/valuation/assessment-db";
import { unitFacts, valueUnit } from "@/lib/valuation/estimate";
import { findProperty } from "@/lib/properties";
import { getProperties, getSnapshot } from "@/lib/server";
import { currentModel } from "@/lib/valuation/model-store";
const methodAccuracy = (a: {
  medianAbsolutePercentageError: number;
  within10Percent: number;
  bandCoverage: number;
}) => ({
  medianAbsolutePercentageError: a.medianAbsolutePercentageError,
  within10Percent: a.within10Percent,
  bandCoverage: a.bandCoverage,
});

export async function GET(request: NextRequest) {
  const p = request.nextUrl.searchParams,
    propertyId = p.get("propertyId") || undefined,
    postcode = p.get("postcode") ?? "",
    type = p.get("type"),
    area = Number(p.get("area")),
    rooms = Number(p.get("rooms")),
    built = Number(p.get("built")),
    lookback = p.get("lookback") ? Number(p.get("lookback")) : DEFAULT_LOOKBACK,
    exclude = parseExclude(p.get("exclude")),
    // Optional fasteignamat in krónur typed by the user (D42); the register's
    // value is used when the property is known.
    entered = p.get("fasteignamat")
      ? Number(p.get("fasteignamat")!.replace(/[.\s]/gu, ""))
      : null;
  if (exclude === null)
    return NextResponse.json(
      { error: "Ógildur listi yfir útilokaðar sölur." },
      { status: 400 },
    );
  if (
    (propertyId !== undefined && !/^\d{7}$/.test(propertyId)) ||
    !/^\d{3}$/.test(postcode) ||
    !["apartment", "house"].includes(type ?? "") ||
    !Number.isFinite(area) ||
    area < 10 ||
    area > 1000 ||
    !Number.isInteger(rooms) ||
    rooms < 1 ||
    rooms > 20 ||
    !Number.isInteger(built) ||
    built < 1000 ||
    built > new Date().getUTCFullYear() ||
    !(LOOKBACKS as readonly number[]).includes(lookback) ||
    (entered !== null &&
      !(Number.isInteger(entered) && entered >= 1e6 && entered <= 1e10))
  )
    return NextResponse.json(
      {
        error:
          "Athugaðu póstnúmer, tegund, stærð, herbergi, byggingarár og fasteignamat.",
      },
      { status: 400 },
    );
  try {
    const { rows } = await getSnapshot(),
      asOf = new Date().toISOString().slice(0, 10),
      // A home without sales (the Reykjavík register, D44) takes its point
      // and floor from the property index.
      unit = unitFacts(
        rows,
        propertyId,
        propertyId
          ? findProperty(await getProperties().catch(() => []), propertyId)
          : null,
      ),
      registered = await assessmentFor(propertyId, asOf),
      // The register's current value wins over a typed one for a known unit.
      assessment: Assessment | null =
        registered.assessment ??
        (entered
          ? { value: entered, year: await enteredAssessmentYear(asOf) }
          : null),
      subject = {
        propertyId,
        postcode,
        type: type as "apartment" | "house",
        area,
        rooms,
        built,
        assessment,
        previousAssessment: registered.previousAssessment,
        floor: unit.floor,
      };
    // Index time adjustment was backtested at the default lookback only
    // (data/evaluation/time-adjustment.json); other lookbacks stay unadjusted.
    const timeIndex =
      lookback === DEFAULT_LOOKBACK
        ? await timeIndexFor(subject.type)
        : undefined;
    // The ensemble with the trained trees (D36) where the time-adjusted
    // estimate applies; the comparables alone otherwise. The unit's
    // fasteignamat and floor go to the forest and the comparables (D42).
    const model = timeIndex ? await currentModel() : null;
    const point = model ? unit.point : null;
    const result = valueUnit(rows, subject, asOf, {
      model,
      timeIndex,
      point,
      lookback,
      exclude,
    });
    // Scenarios rerun the same estimate with one input changed (the index
    // and model as before for every scenario).
    const scenario = (s: Subject, scenarioLookback?: number): Estimate =>
      valueUnit(rows, { ...subject, ...s }, asOf, {
        model,
        timeIndex,
        point,
        lookback: scenarioLookback,
      });
    // The backtest of the path this estimate took (D42): with the unit's
    // fasteignamat, or without one (plain forest, unadjusted comparables).
    const assessedPath = Boolean(result.blend?.assessed);
    const methods = assessedPath
      ? {
          ensemble: blended.paired.ensemble,
          comparables: blended.paired.comparables,
          forest: blended.paired.forest,
        }
      : {
          ensemble: blended.paired.ensemble_plain,
          comparables: blended.paired.baseline,
          forest: blended.paired.forest_v1,
        };
    const unpaired = assessedPath
      ? blended.unpaired.ensemble
      : blended.unpaired.ensemble_plain;
    const evidence = result.blend
      ? {
          ...methods.ensemble,
          tested: unpaired.tested,
          availability: unpaired.estimated / unpaired.tested,
        }
      : timeIndex
        ? {
            ...adjusted.overall.index_adjusted,
            availability:
              adjusted.overall.index_adjusted.estimated /
              adjusted.overall.index_adjusted.tested,
          }
        : backtest.byLookback[
            String(lookback) as keyof typeof backtest.byLookback
          ];
    return NextResponse.json(
      {
        ...result,
        assessmentUsed: assessment
          ? {
              ...assessment,
              source: registered.assessment ? "register" : "entered",
            }
          : null,
        ...(p.get("sensitivity") === "1"
          ? {
              scenarios: sensitivity(subject, asOf, scenario),
            }
          : {}),
        backtest: {
          quarters: result.blend
            ? blended.quarters
            : timeIndex
              ? adjusted.quarters
              : backtest.quarters,
          tested: evidence.tested,
          medianAbsolutePercentageError: evidence.medianAbsolutePercentageError,
          within10Percent: evidence.within10Percent,
          bandCoverage: evidence.bandCoverage,
          availability: evidence.availability,
          ...(result.blend
            ? {
                baseline: {
                  medianAbsolutePercentageError:
                    methods.comparables.medianAbsolutePercentageError,
                  within10Percent: methods.comparables.within10Percent,
                },
                // Each of the three estimates shown side by side (D38), on
                // the same backtest sales.
                methods: {
                  ensemble: methodAccuracy(methods.ensemble),
                  comparables: methodAccuracy(methods.comparables),
                  forest: methodAccuracy(methods.forest),
                },
              }
            : {}),
        },
      },
      { headers: { "Cache-Control": "public, s-maxage=3600" } },
    );
  } catch {
    return NextResponse.json(
      { error: "Gögn eru ekki tiltæk." },
      { status: 503 },
    );
  }
}
