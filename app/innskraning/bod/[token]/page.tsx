import type { Metadata } from "next";
import Link from "next/link";
import styles from "@/components/account.module.css";
import { invitationFor } from "@/lib/auth/accounts";
import { databaseConfigured, getPool } from "@/lib/db/pool";
import { InviteForm } from "../../forms";

export const metadata: Metadata = {
  title: "Boð um aðgang",
  robots: { index: false },
};

type Props = { params: Promise<{ token: string }> };

export default async function InvitePage({ params }: Props) {
  const { token } = await params;
  const invitation = databaseConfigured()
    ? await invitationFor(getPool(), token).catch(() => null)
    : null;
  return (
    <main id="main" className={styles.page}>
      <span className="eyebrow">AÐGANGUR</span>
      <h1>Stofna aðgang</h1>
      {invitation ? (
        <>
          <p className="intro">
            Boðið er fyrir <strong>{invitation.email}</strong>
            {invitation.role === "admin" ? " með kerfisstjóraréttindum" : ""}.
            Veldu lykilorð til að ljúka skráningu.
          </p>
          <InviteForm token={token} email={invitation.email} />
        </>
      ) : (
        <p className="notice">
          Boðið er ógilt, útrunnið eða þegar notað. Biddu kerfisstjóra um nýtt
          boð eða <Link href="/innskraning">skráðu þig inn</Link>.
        </p>
      )}
    </main>
  );
}
