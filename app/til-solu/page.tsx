import type { Metadata } from "next";
import { ListingsExplorer } from "@/components/listings-explorer";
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
  const key = (await searchParams).eign;
  return (
    <ListingsExplorer
      initialKey={typeof key === "string" && key.length < 140 ? key : null}
    />
  );
}
