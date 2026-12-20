import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import styles from "@/components/account.module.css";
import { requireUser } from "@/lib/auth/session";
import { databaseConfigured } from "@/lib/db/pool";
import { ChangePasswordForm } from "./forms";

export const metadata: Metadata = {
  title: "Aðgangur",
  robots: { index: false },
};

export default async function AccountPage() {
  await connection(); // per request, also in a build without DATABASE_URL
  if (!databaseConfigured())
    return (
      <main id="main" className={styles.page}>
        <h1>Aðgangur</h1>
        <p className="notice">
          Aðgangar eru ekki virkir á þessari uppsetningu.
        </p>
      </main>
    );
  const user = await requireUser("/adgangur");
  return (
    <main id="main" className={styles.page}>
      <span className="eyebrow">AÐGANGUR · {user.email}</span>
      <h1>Breyta lykilorði</h1>
      <p className="intro">
        Sláðu inn núverandi lykilorð og veldu nýtt. Aðrar innskráningar á
        aðganginn (t.d. í öðrum tækjum) falla úr gildi; þessi helst.
      </p>
      <ChangePasswordForm email={user.email} />
      <p>
        <Link href="/minar-eignir">← Mínar eignir</Link>
      </p>
    </main>
  );
}
