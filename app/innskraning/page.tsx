import type { Metadata } from "next";
import { redirect } from "next/navigation";
import styles from "@/components/account.module.css";
import { currentUser } from "@/lib/auth/session";
import { databaseConfigured } from "@/lib/db/pool";
import { LoginForm } from "./forms";

export const metadata: Metadata = {
  title: "Innskráning",
  robots: { index: false },
};

type Props = { searchParams: Promise<{ next?: string }> };

export default async function LoginPage({ searchParams }: Props) {
  const raw = (await searchParams).next ?? "/minar-eignir";
  const next =
    raw.startsWith("/") && !raw.startsWith("//") ? raw : "/minar-eignir";
  if (await currentUser()) redirect(next);
  return (
    <main id="main" className={styles.page}>
      <span className="eyebrow">AÐGANGUR</span>
      <h1>Innskráning</h1>
      <p className="intro">
        Aðgangur er aðeins með boði. Mínar eignir, vöktun og vistaðir
        útreikningar eru bundnir við þinn aðgang og sjást engum öðrum.
      </p>
      {databaseConfigured() ? (
        <LoginForm next={next} />
      ) : (
        <p className="notice">
          Innskráning er ekki virk á þessari uppsetningu (enginn gagnagrunnur
          tengdur).
        </p>
      )}
    </main>
  );
}
