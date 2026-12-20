import { Suspense } from "react";
import { Explorer } from "@/components/explorer";
import { ListingMarketSection } from "@/components/listing-market";
import { shareMetadata } from "@/lib/card";
import { parseView } from "@/lib/share";
type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};
export async function generateMetadata({ searchParams }: Props) {
  return shareMetadata(await searchParams, "Markaðurinn");
}
export default async function Market({ searchParams }: Props) {
  const params = await searchParams;
  return (
    <Explorer
      dashboard
      initialView={parseView(params)}
      extra={
        // Database section; renders nothing when DATABASE_URL is unset.
        <Suspense fallback={null}>
          <ListingMarketSection searchParams={params} />
        </Suspense>
      }
    />
  );
}
