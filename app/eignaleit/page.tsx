import type { Metadata } from "next";
import { ListingsExplorer } from "@/components/listings-explorer";
import { parseListingFilters } from "@/lib/listing-filters";
type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};
export const metadata: Metadata = {
  title: "Eignaleit — eignir til sölu á korti",
  description:
    "Leitaðu að eignum sem eru til sölu núna á korti og berðu ásett fermetraverð saman við raunverulegt kaupverð í hverfinu.",
};
export default async function ListingsPage({ searchParams }: Props) {
  return <ListingsExplorer initial={parseListingFilters(await searchParams)} />;
}
