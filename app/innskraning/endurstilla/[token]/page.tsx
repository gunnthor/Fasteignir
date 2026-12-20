import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import styles from "@/components/account.module.css";
import { passwordResetFor } from "@/lib/auth/accounts";
import { databaseConfigured, getPool } from "@/lib/db/pool";
import { ResetForm } from "../../forms";

export const metadata: Metadata = {
  title: "Nýtt lykilorð",
  robots: { index: false },
  // The token is in the address: never send it on to another site.
  referrer: "no-referrer",
};

type Props = { params: Promise<{ token: string }> };

export default async function ResetPage({ params }: Props) {
  await connection(); // per request, also in a build without DATABASE_URL
  const { token } = await params;
  const reset = databaseConfigured()
    ? await passwordResetFor(getPool(), token).catch(() => null)
    : null;
  return (
    <main id="main" className={styles.page}>
      <span className="eyebrow">AÐGANGUR</span>
      <h1>Nýtt lykilorð</h1>
      {reset ? (
        <>
          <p className="intro">
            Veldu nýtt lykilorð fyrir <strong>{reset.email}</strong>. Allar
            aðrar innskráningar á aðganginn falla úr gildi.
          </p>
          <ResetForm token={token} email={reset.email} />
        </>
      ) : (
        <p className="notice">
          Hlekkurinn er ógildur, útrunninn eða þegar notaður. Biddu kerfisstjóra
          um nýjan hlekk eða <Link href="/innskraning">skráðu þig inn</Link>.
        </p>
      )}
    </main>
  );
}
