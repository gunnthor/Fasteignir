import type { Metadata } from "next";
import { UnsubscribeClient } from "@/components/eignavakt-client";
export const metadata: Metadata = {
  title: "Afskrá eignavakt",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};
export default function UnsubscribePage() {
  return (
    <main id="main" className="insight-page ev-page">
      <span className="eyebrow">EIGNAVAKT</span>
      <h1>Afskrá eignavakt</h1>
      <UnsubscribeClient />
    </main>
  );
}
