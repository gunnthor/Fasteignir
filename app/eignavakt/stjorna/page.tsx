import type { Metadata } from "next";
import { ManageClient } from "@/components/eignavakt-client";
export const metadata: Metadata = {
  title: "Mín eignavakt",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};
export default function ManagePage() {
  return (
    <main id="main" className="insight-page ev-page">
      <span className="eyebrow">EIGNAVAKT</span>
      <h1>Mín eignavakt</h1>
      <ManageClient />
    </main>
  );
}
