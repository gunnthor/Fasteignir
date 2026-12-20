import type { Metadata } from "next";
import styles from "@/components/admin.module.css";
import { connection } from "next/server";
import { requireAdmin } from "@/lib/auth/session";
import { databaseConfigured } from "@/lib/db/pool";
import { AdminNav } from "./nav";

export const metadata: Metadata = {
  title: "Kerfisstjórn",
  robots: { index: false, follow: false },
};

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await connection(); // per request, also in a build without DATABASE_URL
  if (!databaseConfigured())
    return (
      <main id="main" className={styles.page}>
        <h1>Kerfisstjórn</h1>
        <p className="notice">Enginn gagnagrunnur tengdur (DATABASE_URL).</p>
      </main>
    );
  const admin = await requireAdmin();
  return (
    <main id="main" className={styles.page}>
      <span className="eyebrow">KERFISSTJÓRN · {admin.email}</span>
      <AdminNav />
      {children}
    </main>
  );
}
