import type { Metadata } from "next";
import { connection } from "next/server";
import { ListingsExplorer } from "@/components/listings-explorer";
import { parseListingFilters } from "@/lib/listing-filters";
import { requireUser } from "@/lib/auth/session";
import { databaseConfigured } from "@/lib/db/pool";
type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};
export const metadata: Metadata = {
  title: "Eignaleit — eignir til sölu á korti",
  description:
    "Leitaðu að eignum sem eru til sölu núna á korti og berðu ásett fermetraverð saman við raunverulegt kaupverð í hverfinu.",
};
export default async function ListingsPage({ searchParams }: Props) {
  await connection(); // per request, also in a build without DATABASE_URL
  const params = await searchParams;
  // From the database the listings are for signed-in users (D28, as D18).
  if (databaseConfigured()) {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params))
      for (const x of Array.isArray(v) ? v : v == null ? [] : [v])
        query.append(k, x);
    const q = query.toString();
    await requireUser(`/eignaleit${q ? `?${q}` : ""}`);
  }
  return <ListingsExplorer initial={parseListingFilters(params)} />;
}
