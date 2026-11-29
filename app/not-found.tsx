import Link from "next/link";
import { NAV } from "@/lib/nav";
export const metadata = { title: "Síða fannst ekki" };
export default function NotFound() {
  return (
    <main id="main" className="insight-page status-page">
      <span className="eyebrow">404</span>
      <h1>Þessi síða fannst ekki</h1>
      <p className="intro">
        Slóðin gæti verið röng eða síðan færð. Eign eða svæði sem ekkert er
        skráð um í kaupskrá HMS hefur enga síðu.
      </p>
      <ul className="status-links">
        <li>
          <Link href="/">Kort af söluverði</Link>
        </li>
        <li>
          <Link href="/verdmat">Verðmat</Link>
        </li>
        {NAV.flatMap((i) => ("links" in i ? i.links : [])).map((l) => (
          <li key={l.href}>
            <Link href={l.href}>{l.label}</Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
