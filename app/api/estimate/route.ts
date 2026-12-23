import { NextRequest, NextResponse } from "next/server";
import { getSnapshot } from "@/lib/server";
import {
  estimate,
  parseExclude,
  sensitivity,
  LOOKBACKS,
  DEFAULT_LOOKBACK,
  type Subject,
} from "@/lib/analytics";
import backtest from "@/data/evaluation/comparables.json";
import adjusted from "@/data/evaluation/time-adjustment.json";
import blended from "@/data/evaluation/ensemble.json";
import { timeIndexFor } from "@/lib/index-series";
import { blendEstimate, pointFor } from "@/lib/valuation/blend";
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
    exclude = parseExclude(p.get("exclude"));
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
    !(LOOKBACKS as readonly number[]).includes(lookback)
  )
    return NextResponse.json(
      { error: "Athugaðu póstnúmer, tegund, stærð, herbergi og byggingarár." },
      { status: 400 },
    );
  try {
    const { rows } = await getSnapshot(),
      asOf = new Date().toISOString().slice(0, 10),
      subject = {
        propertyId,
        postcode,
        type: type as "apartment" | "house",
        area,
        rooms,
        built,
      };
    // Index time adjustment was backtested at the default lookback only
    // (data/evaluation/time-adjustment.json); other lookbacks stay unadjusted.
    const timeIndex =
      lookback === DEFAULT_LOOKBACK
        ? await timeIndexFor(subject.type)
        : undefined;
    // The ensemble with the trained trees (D36) where the time-adjusted
    // estimate applies; the comparables alone otherwise.
    const model = timeIndex ? await currentModel() : null;
    const point = model ? pointFor(rows, propertyId) : null;
    const adjust = (e: ReturnType<typeof estimate>, s: Subject) =>
      blendEstimate(e, s, { model, timeIndex, point, asOf });
    const result = adjust(
      estimate(rows, subject, asOf, { lookback, timeIndex, exclude }),
      subject,
    );
    const evidence = result.blend
      ? {
          ...blended.unpaired.ensemble,
          availability:
            blended.unpaired.ensemble.estimated /
            blended.unpaired.ensemble.tested,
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
        ...(p.get("sensitivity") === "1"
          ? {
              scenarios: sensitivity(rows, subject, asOf, timeIndex, adjust),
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
                    blended.paired.baseline.medianAbsolutePercentageError,
                  within10Percent: blended.paired.baseline.within10Percent,
                },
                // Each of the three estimates shown side by side (D38), on
                // the same backtest sales.
                methods: {
                  ensemble: methodAccuracy(blended.paired.ensemble),
                  comparables: methodAccuracy(blended.paired.baseline),
                  forest: methodAccuracy(blended.paired.forest),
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
