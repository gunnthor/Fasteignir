import type { Metadata } from "next";
import { VerifyClient } from "@/components/eignavakt-client";
export const metadata: Metadata = {
  title: "Staðfesta eignavakt",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};
export default function VerifyPage() {
  return (
    <main id="main" className="insight-page ev-page">
      <span className="eyebrow">EIGNAVAKT</span>
      <h1>Staðfestu netfangið</h1>
      <VerifyClient />
    </main>
  );
}
