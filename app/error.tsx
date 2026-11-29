"use client";
import Link from "next/link";
import { useEffect } from "react";
import { RotateCcw } from "lucide-react";
export default function Error({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => console.error(error), [error]);
  return (
    <main id="main" className="insight-page status-page">
      <span className="eyebrow">VILLA</span>
      <h1>Ekki tókst að birta síðuna</h1>
      <p className="intro">
        Gögnin bárust ekki eða úrvinnsla þeirra mistókst. Engar tölur eru sýndar
        í stað þeirra sem vantar. Þetta er oftast tímabundið.
      </p>
      <p className="status-actions">
        <button className="primary-button" onClick={() => retry()}>
          <RotateCcw size={16} /> Reyna aftur
        </button>
        <Link className="text-button" href="/">
          Fara á forsíðu
        </Link>
      </p>
    </main>
  );
}
