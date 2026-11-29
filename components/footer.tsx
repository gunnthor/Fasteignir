import Link from "next/link";
import { NAV } from "@/lib/nav";
import { strings } from "@/lib/format";
export function Footer() {
  return (
    <footer className="site-footer">
      <div className="footer-inner">
        <div className="footer-about">
          <strong>Fasteign</strong>
          <p>
            Þinglýst kaupverð íbúða á höfuðborgarsvæðinu. {strings.source}.
            Ásett verð í auglýsingum birtist aðeins undir „Til sölu“ og er
            alltaf merkt sérstaklega.
          </p>
          <p>
            Óháð verkefni, ekki á vegum HMS. Engar upplýsingar um kaupendur eða
            seljendur eru birtar.
          </p>
        </div>
        <nav aria-label="Allar síður">
          <div>
            <h2>Kort og verðmat</h2>
            <ul>
              <li>
                <Link href="/">Kort af söluverði</Link>
              </li>
              <li>
                <Link href="/til-solu">Fasteignir til sölu</Link>
              </li>
              <li>
                <Link href="/verdmat">Verðmat</Link>
              </li>
              <li>
                <Link href="/um-gognin">Um gögnin og aðferðir</Link>
              </li>
            </ul>
          </div>
          {NAV.flatMap((item) =>
            "links" in item
              ? [
                  <div key={item.id}>
                    <h2>{item.label}</h2>
                    <ul>
                      {item.links.map((l) => (
                        <li key={l.href}>
                          <Link href={l.href}>{l.label}</Link>
                        </li>
                      ))}
                    </ul>
                  </div>,
                ]
              : [],
          )}
        </nav>
      </div>
    </footer>
  );
}
