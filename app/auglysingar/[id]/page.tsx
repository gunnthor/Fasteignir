// One advertisement in full (D31): photos, description, the advertiser's
// facts next to the register's, and what we have observed (price history,
// time on market). Signed-in users only, like the rest of the advertisement
// data: the source (fasteignir.visir.is) is unlicensed.
import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { AdGallery } from "@/components/ad-gallery";
import styles from "@/components/listing-ad.module.css";
import { requireUser } from "@/lib/auth/session";
import { databaseConfigured, getPool } from "@/lib/db/pool";
import { date, num, percent, year } from "@/lib/format";
import { loadAd, type AdView } from "@/lib/listing-ad";
import { readOnly } from "@/lib/listing-analytics";

export const metadata: Metadata = {
  title: "Söluauglýsing",
  robots: { index: false },
};

type Props = { params: Promise<{ id: string }> };

const STATUS_LABEL: Record<string, string> = {
  active: "Í auglýsingu",
  reserved: "Frátekin",
  unavailable: "Sást ekki í síðustu sókn",
  removed: "Ekki lengur auglýst",
  sold_reported: "Seld skv. auglýsanda",
  sold_confirmed: "Sala staðfest í kaupskrá",
  out_of_scope: "Utan vaktaðra póstnúmera",
};

const EVENT_LABEL: Record<string, string> = {
  listed: "Fyrst séð",
  price_reduced: "Verð lækkað",
  price_increased: "Verð hækkað",
  price_hidden: "Verð tekið út",
  price_shown: "Verð birt",
  unavailable: "Sást ekki",
  seen_again: "Sást aftur",
  removed: "Ekki lengur auglýst",
  relisted: "Auglýst aftur",
  reserved: "Frátekin",
  sold_reported: "Seld skv. auglýsanda",
  sold_confirmed: "Sala staðfest",
  details_changed: "Upplýsingum breytt",
  out_of_scope: "Utan vaktaðra póstnúmera",
};

const kr = (n: number | null) => (n === null ? "—" : `${num(n)} kr.`);

function Facts({ ad }: { ad: AdView }) {
  const d = ad.details;
  const rows: [string, ReactNode][] = [];
  if (ad.areaM2 !== null) rows.push(["Stærð", `${num(ad.areaM2)} m²`]);
  if (ad.pricePerM2 !== null) rows.push(["Kr./m²", kr(ad.pricePerM2)]);
  if (ad.rooms !== null) rows.push(["Herbergi", num(ad.rooms)]);
  if (ad.bedrooms !== null) rows.push(["Svefnherbergi", num(ad.bedrooms)]);
  if (d?.bathrooms != null) rows.push(["Baðherbergi", num(d.bathrooms)]);
  const built = d?.builtYear ?? ad.registerBuiltYear;
  if (built !== null && built !== undefined)
    rows.push([
      "Byggt",
      <>
        {year(built)}
        {d?.builtYear != null &&
          ad.registerBuiltYear !== null &&
          ad.registerBuiltYear !== d.builtYear && (
            <small>fasteignaskrá: {year(ad.registerBuiltYear)}</small>
          )}
      </>,
    ]);
  if (d?.fasteignamat != null) rows.push(["Fasteignamat", kr(d.fasteignamat)]);
  if (d?.brunabotamat != null) rows.push(["Brunabótamat", kr(d.brunabotamat)]);
  if (d?.encumbrances != null) rows.push(["Áhvílandi", kr(d.encumbrances)]);
  if (ad.estimate)
    rows.push([
      "Áætlað verð",
      <>
        {kr(ad.estimate.central)}
        <small>
          {ad.price !== null && ad.estimate.central > 0
            ? `ásett ${percent((100 * (ad.price - ad.estimate.central)) / ad.estimate.central)} miðað við mat`
            : `reiknað ${date(ad.estimate.on)}`}
        </small>
        {ad.estimate.basis === "listing" && (
          <small data-testid="estimate-from-ad">
            metið út frá auglýsingunni (stærð, herbergi,{" "}
            {ad.estimate.builtAssumed
              ? "sem nýbygging, því byggingarár vantar"
              : "byggingarár"}
            {ad.estimate.assessed ? ", fasteignamat" : ""}), því hún tengist
            ekki skráðri eign
          </small>
        )}
      </>,
    ]);
  rows.push([
    "Dagar á markaði",
    <>
      {ad.daysKnown ? num(ad.days) : `≥ ${num(ad.days)}`}
      <small>fyrst séð {date(ad.firstSeen)}</small>
    </>,
  ]);
  if (ad.reductions > 0) rows.push(["Verðlækkanir", num(ad.reductions)]);
  if (ad.statedFastnum || ad.fastnum)
    rows.push([
      "Fastanúmer",
      <>
        F{ad.statedFastnum ?? ad.fastnum}
        {!ad.fastnum && <small>ekki tengt íbúð í skrá</small>}
      </>,
    ]);
  if (d?.listedOn)
    rows.push([
      "Skráð á fasteignir.is",
      <>
        {date(d.listedOn)}
        <small>skv. auglýsanda</small>
      </>,
    ]);
  if (ad.agency) rows.push(["Fasteignasala", ad.agency]);
  return (
    <dl className={`panel ${styles.facts}`} data-testid="ad-facts">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export default async function AdPage({ params }: Props) {
  await connection();
  const raw = (await params).id;
  if (!/^\d{1,12}$/.test(raw)) notFound();
  if (!databaseConfigured()) notFound();
  await requireUser(`/auglysingar/${raw}`);
  const ad = await readOnly(getPool(), (c) => loadAd(c, Number(raw)));
  if (!ad) notFound();
  const d = ad.details;
  const place = [ad.postcode, ad.municipality].filter(Boolean).join(" ");
  const live = ad.status === "active" || ad.status === "reserved";
  return (
    <main id="main" className="insight-page" data-testid="ad-page">
      <Link className={styles.back} href="/auglysingar">
        ← Auglýsingasafn
      </Link>
      <div className={styles.header}>
        <div>
          <span className="eyebrow">
            SÖLUAUGLÝSING · {ad.typeLabel.toUpperCase()}
          </span>
          <h1>{ad.address.replace(/,\s*\d{3}(?:\s.*)?$/u, "")}</h1>
          <p className={styles.place}>{place}</p>
          {!live && (
            <span className={styles.status} data-testid="ad-status">
              {STATUS_LABEL[ad.status] ?? ad.status}
              {ad.status === "sold_confirmed" &&
              ad.soldPrice !== null &&
              ad.soldDate
                ? ` · kaupverð ${num(ad.soldPrice)} kr. (${date(ad.soldDate)})`
                : ""}
            </span>
          )}
        </div>
        <div className={styles.price}>
          <strong data-testid="ad-price">
            {ad.price === null ? "Verð ekki gefið" : `${num(ad.price)} kr.`}
          </strong>
          {ad.originalPrice !== null &&
            ad.price !== null &&
            ad.originalPrice !== ad.price && (
              <small>áður {num(ad.originalPrice)} kr.</small>
            )}
        </div>
      </div>

      <div className={styles.layout}>
        <div>
          {ad.photos.length > 0 ? (
            <AdGallery photos={ad.photos} title={ad.address} />
          ) : (
            <p className="notice">Engar myndir fylgja auglýsingunni.</p>
          )}
          <Facts ad={ad} />
          {d && d.features.length + d.described.length > 0 && (
            <ul
              className={styles.features}
              aria-label="Eiginleikar"
              data-testid="ad-features"
            >
              {d.features.map((f) => (
                <li key={f}>{f}</li>
              ))}
              {d.described.map((f) => (
                <li
                  key={f}
                  className={styles.described}
                  title="Nefnt í lýsingunni, ekki merkt sem eiginleiki í auglýsingunni"
                >
                  {f} <small>(úr lýsingu)</small>
                </li>
              ))}
            </ul>
          )}
          <section
            className={`panel ${styles.description}`}
            aria-labelledby="lysing"
          >
            <h2 id="lysing">Lýsing</h2>
            {d?.description ? (
              <div className={styles.text} data-testid="ad-description">
                {d.description}
              </div>
            ) : (
              <p className="micro">
                {d
                  ? "Ekki tókst að lesa lýsinguna; opnaðu auglýsinguna á fasteignir.visir.is."
                  : "Lýsing og myndir hafa ekki verið sóttar enn; þær bætast við í næstu uppfærslu (á þriggja tíma fresti)."}
              </p>
            )}
          </section>
        </div>

        <aside className={styles.side}>
          <div className={`panel ${styles.box}`}>
            <h2>Auglýsingin</h2>
            {ad.url && (
              <a
                className={styles.primaryLink}
                href={ad.url}
                target="_blank"
                rel="noreferrer nofollow"
                data-testid="ad-source-link"
              >
                Opna á fasteignir.visir.is ↗
              </a>
            )}
            {ad.fastnum && (
              <Link
                className={styles.secondaryLink}
                href={`/eign/${ad.fastnum}`}
              >
                Eignin: kaupsaga og verðmat
              </Link>
            )}
            <p className="micro">
              Lýsing, myndir og upplýsingar eru auglýsandans. Kaupverð kemur
              aðeins úr kaupskrá HMS.
            </p>
          </div>

          {ad.priceHistory.length > 0 && (
            <div className={`panel ${styles.box}`}>
              <h2>Verðsaga</h2>
              <ul className={styles.history} data-testid="ad-price-history">
                {ad.priceHistory.map((p) => (
                  <li key={p.at}>
                    <span>{date(p.at)}</span>
                    <span>
                      {p.price === null
                        ? "Verð ekki gefið"
                        : `${num(p.price)} kr.`}
                    </span>
                  </li>
                ))}
              </ul>
              {!ad.daysKnown && (
                <p className="micro">
                  Var þegar í auglýsingu þegar söfnun hófst {date(ad.firstSeen)}
                  ; eldri verðbreytingar eru óþekktar.
                </p>
              )}
            </div>
          )}

          {ad.events.length > 0 && (
            <div className={`panel ${styles.box}`}>
              <h2>Saga auglýsingar</h2>
              <ul className={styles.history}>
                {ad.events.map((e, i) => (
                  <li key={`${e.at}-${i}`}>
                    <span>{date(e.at)}</span>
                    <span>{EVENT_LABEL[e.event] ?? e.event}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {ad.works.length > 0 && (
            <div className={`panel ${styles.box}`}>
              <h2>Framkvæmdir</h2>
              <ul className={styles.history} data-testid="ad-works">
                {ad.works.map((w) => (
                  <li key={w.label}>
                    <span>{w.label}</span>
                    <span>
                      {w.year ? year(w.year) : "ár óþekkt"}
                      {w.verified ? " (staðfest)" : ""}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="micro">
                Lesið úr lýsingum og skráningum; ekki staðfest nema merkt sé.
              </p>
            </div>
          )}

          {ad.otherAds.length > 0 && (
            <div className={`panel ${styles.box}`}>
              <h2>Sama eign í öðrum auglýsingum</h2>
              <ul>
                {ad.otherAds.map((o) => (
                  <li key={o.listingId}>
                    <Link href={`/auglysingar/${o.listingId}`}>
                      {o.agency ?? "Auglýsing"} ·{" "}
                      {o.price === null
                        ? "verð ekki gefið"
                        : `${num(o.price)} kr.`}
                    </Link>{" "}
                    <small>({STATUS_LABEL[o.status] ?? o.status})</small>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>

      <p className="micro">
        Auglýsingin er af fasteignir.visir.is og er aðeins sýnd innskráðum
        notendum þessa vefs. Myndirnar eru birtar beint af vef auglýsandans og
        ekki afritaðar.
        {d ? ` Auglýsingasíðan var lesin ${date(d.fetchedAt)}.` : ""} Áætlað
        verð er reiknað úr þinglýstum sölum og þekkir ekki ástand eignarinnar.
      </p>
    </main>
  );
}
