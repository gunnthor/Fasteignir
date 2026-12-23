// Unsubscribe page behind the link in every notification email (§25, D39).
// Opening it changes nothing (mail scanners follow links); a button does.
// No sign-in: the token turns email off for one account and nothing else.
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import styles from "@/components/account.module.css";
import { unsubscribeTarget } from "@/lib/app/notification-prefs";
import { databaseConfigured, getPool } from "@/lib/db/pool";
import { unsubscribeAction } from "../actions";

export const metadata: Metadata = {
  title: "Afþakka tölvupóst",
  robots: { index: false, follow: false },
  // The token is in the address: never send it on to another site.
  referrer: "no-referrer",
};

type Props = {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ vakt?: string; lokid?: string }>;
};

export default async function UnsubscribePage({ params, searchParams }: Props) {
  await connection(); // per request, also in a build without DATABASE_URL
  const { token } = await params;
  const { vakt, lokid } = await searchParams;
  const watchId = vakt && /^\d{1,12}$/u.test(vakt) ? Number(vakt) : null;
  const target = databaseConfigured()
    ? await unsubscribeTarget(getPool(), token, watchId).catch(() => null)
    : null;
  return (
    <main id="main" className={styles.page}>
      <span className="eyebrow">TILKYNNINGAR</span>
      <h1>Afþakka tölvupóst</h1>
      {!target ? (
        <p className="notice">
          Hlekkurinn er ógildur. Þú getur breytt tilkynningum á{" "}
          <Link href="/minar-eignir#voktun">Mínum eignum</Link> eftir
          innskráningu.
        </p>
      ) : lokid === "allt" && !target.emailNotifications ? (
        <p role="status" className="intro">
          Enginn tölvupóstur verður sendur á{" "}
          <strong>{target.maskedEmail}</strong>. Tilkynningar birtast áfram á
          Mínum eignum, og þar má kveikja aftur á tölvupósti.
        </p>
      ) : lokid === "vakt" && target.watch?.frequency === "web" ? (
        <p role="status" className="intro">
          Vöktunin <strong>{target.watch.label}</strong> sendir ekki lengur
          tölvupóst. Tilkynningar um hana birtast áfram á Mínum eignum.
        </p>
      ) : (
        <>
          <p className="intro">
            Tilkynningar um vaktaðar eignir eru sendar á{" "}
            <strong>{target.maskedEmail}</strong>.
            {!target.emailNotifications &&
              " Tölvupóstur er þegar afþakkaður fyrir aðganginn."}
          </p>
          {target.watch && target.watch.frequency !== "web" && (
            <form action={unsubscribeAction}>
              <input type="hidden" name="token" value={token} />
              <input type="hidden" name="vakt" value={target.watch.id} />
              <p>
                <button className={styles.submit}>
                  Hætta tölvupósti um þessa vöktun
                </button>
              </p>
              <p className="micro">
                {target.watch.label}. Tilkynningar um hana birtast áfram á Mínum
                eignum.
              </p>
            </form>
          )}
          {target.emailNotifications && (
            <form action={unsubscribeAction}>
              <input type="hidden" name="token" value={token} />
              <input type="hidden" name="scope" value="all" />
              <p>
                <button className={styles.submit}>
                  Hætta öllum tölvupósti frá Fasteign
                </button>
              </p>
            </form>
          )}
        </>
      )}
      <p>
        <Link href="/minar-eignir#voktun">Stillingar tilkynninga</Link> (krefst
        innskráningar)
      </p>
    </main>
  );
}
