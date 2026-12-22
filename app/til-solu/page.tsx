import type { Metadata } from "next";
import { connection } from "next/server";
import { TilSoluExplorer } from "@/components/til-solu-explorer";
import { requireUser } from "@/lib/auth/session";
import { tilSoluFromDatabase } from "@/lib/til-solu-db";
type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};
export const metadata: Metadata = {
  title: "Fasteignir til sölu",
  description:
    "Kort af eignum sem eru auglýstar til sölu, með ásettu verði. Teiknaðu vaktarsvæði og fáðu tölvupóst þegar ný eign birtist.",
  alternates: { canonical: "/til-solu" },
};
export default async function ForSalePage({ searchParams }: Props) {
  await connection(); // per request, also in a build without DATABASE_URL
  const key = (await searchParams).eign;
  const eign = typeof key === "string" && key.length < 140 ? key : null;
  // From the database the advertisements are for signed-in users (D32).
  if (tilSoluFromDatabase())
    await requireUser(
      eign ? `/til-solu?eign=${encodeURIComponent(eign)}` : "/til-solu",
    );
  return <TilSoluExplorer initialKey={eign} />;
}
