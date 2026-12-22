import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BuildingHistory } from "@/components/building-history";
import {
  AdHistorySection,
  askingPrice,
  AssessmentSection,
  RenovationSection,
  ValuationHistory,
  WatchSection,
  type Viewer,
} from "@/components/property-db-sections";
import {
  ComparablesSection,
  MaintenanceSection,
  NearbySection,
  Overview,
} from "@/components/property-overview";
import { SalesHistory } from "@/components/sales-history";
import { nearby } from "@/lib/app/nearby";
import { currentUser } from "@/lib/auth/session";
import { databaseConfigured, getPool } from "@/lib/db/pool";
import { lookupHistory } from "@/lib/history-lookup";
import { timeIndexFor } from "@/lib/index-series";
import { getProperties, getSnapshot } from "@/lib/server";
import { findProperty, withUnit } from "@/lib/properties";
import { propertyRecord } from "@/lib/property-db";
import {
  areaIndexChange,
  estimateForUnit,
  headlineEstimate,
  priceDevelopment,
  overviewData,
} from "@/lib/property-overview";
import { siblingsOf } from "@/lib/units";

type Props = { params: Promise<{ fastnum: string }> };
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const h = await lookupHistory((await params).fastnum).catch(() => null);
  return h
    ? {
        title: `${h.address}, ${h.postcode}`,
        description: `${h.address} (fastanúmer ${h.propertyId}): áætlað markaðsverð, skráðir kaupsamningar úr kaupskrá HMS, sambærilegar sölur, viðhaldsþörf og nágrenni.`,
      }
    : { title: "Eign" };
}
// Other properties at the same staðfang, so a unit can be told apart from its
// neighbours. Missing when the property index is unavailable.
async function units(id: string) {
  try {
    const rows = await getProperties(),
      p = findProperty(rows, id);
    if (!p) return null;
    return {
      ...withUnit(rows, p),
      siblings: siblingsOf(rows, p).slice(0, 120),
    };
  } catch {
    return null;
  }
}
async function report() {
  try {
    const r = (await getSnapshot()).report;
    return { generatedAt: r.generatedAt, latestSale: r.latestSale };
  } catch {
    return null;
  }
}

export default async function PropertyPage({ params }: Props) {
  const id = (await params).fastnum,
    asOf = new Date().toISOString().slice(0, 10),
    db = databaseConfigured();
  const [history, unit, record, user, rep] = await Promise.all([
    lookupHistory(id),
    units(id),
    propertyRecord(id),
    currentUser(),
    report(),
  ]);
  if (!history) notFound();
  const viewer: Viewer = user ? { userId: user.userId } : null;
  const [valuation, data, around, indexChange] = await Promise.all([
    unit ? estimateForUnit(unit, asOf) : null,
    overviewData(history.propertyId, { ads: Boolean(viewer) }),
    db
      ? nearby(getPool(), history.propertyId).catch(() => null)
      : Promise.resolve(null),
    history.latest.price > 0
      ? areaIndexChange(
          unit?.type ?? history.latest.type,
          history.latest.date,
          asOf,
        )
      : null,
  ]);
  const headline = headlineEstimate(record?.valuations ?? [], valuation, asOf);
  // The property's sales against the area index (§19 "Price development").
  const indexType = unit?.type ?? history.latest.type;
  const development =
    indexType === "apartment" || indexType === "house"
      ? priceDevelopment(history.sales, await timeIndexFor(indexType), asOf)
      : null;
  // Advertisement data is for signed-in users only (D33), also in the
  // building timeline.
  const timelineRecord =
    record && !viewer ? { ...record, listings: [] } : record;
  // Sections in page order; only those that render (§19 navigation).
  const sections: [string, string][] = [
    ["yfirlit", "Yfirlit"],
    ...(unit ? ([["unit-title", "Eining"]] as [string, string][]) : []),
    ["kaupsaga", "Kaupsaga"],
    ...(record ? ([["auglysingar", "Verðsaga"]] as [string, string][]) : []),
    ...(record?.valuations.length
      ? ([["verdmatssaga", "Verðmat"]] as [string, string][])
      : []),
    ["sambaerilegar", "Sambærilegar eignir"],
    ["vidhald", "Viðhald"],
    ...(record
      ? ([
          ["framkvaemdir", "Framkvæmdir"],
          ...(record.assessments.length
            ? [["fasteignamat", "Fasteignamat"]]
            : []),
        ] as [string, string][])
      : []),
    ["building-history-title", "Saga hússins"],
    ["nagrenni", "Nágrenni"],
    ...(record ? ([["voktun", "Vöktun"]] as [string, string][]) : []),
  ];
  return (
    <SalesHistory
      history={history}
      unit={unit}
      sections={sections}
      overview={
        <Overview
          fastnum={history.propertyId}
          history={history}
          unit={unit}
          record={record}
          data={data}
          headline={headline}
          valuation={valuation}
          indexChange={indexChange}
          development={development}
          nearby={around}
          viewer={viewer}
          report={rep}
          asOf={asOf}
        />
      }
    >
      {record && (
        <AdHistorySection
          fastnum={history.propertyId}
          record={record}
          viewer={viewer}
        />
      )}
      {record && (
        <ValuationHistory
          valuations={record.valuations}
          fastnum={history.propertyId}
          asking={viewer ? askingPrice(record) : null}
        />
      )}
      <ComparablesSection fastnum={history.propertyId} valuation={valuation} />
      <MaintenanceSection
        fastnum={history.propertyId}
        parts={data?.parts ?? null}
        databaseAvailable={Boolean(data)}
      />
      {record && (
        <RenovationSection
          fastnum={history.propertyId}
          record={record}
          viewer={viewer}
        />
      )}
      {record && <AssessmentSection record={record} />}
      <BuildingHistory history={history} record={timelineRecord} />
      <NearbySection nearby={around} viewer={viewer} databaseAvailable={db} />
      {record && <WatchSection fastnum={history.propertyId} viewer={viewer} />}
    </SalesHistory>
  );
}
