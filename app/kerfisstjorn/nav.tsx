"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import styles from "@/components/admin.module.css";

const LINKS = [
  ["/kerfisstjorn", "Yfirlit"],
  ["/kerfisstjorn/gagnalindir", "Gagnalindir"],
  ["/kerfisstjorn/innlestrar", "Innlestrar"],
  ["/kerfisstjorn/keyrslur", "Keyrslusaga"],
  ["/kerfisstjorn/gagnagaedi", "Gagnagæði"],
  ["/kerfisstjorn/yfirferd", "Ótengdar færslur"],
  ["/kerfisstjorn/framkvaemdir", "Framkvæmdasaga"],
  ["/kerfisstjorn/verdmat", "Verðmatslíkön"],
  ["/kerfisstjorn/tilkynningar", "Tilkynningar"],
  ["/kerfisstjorn/notendur", "Notendur"],
  ["/kerfisstjorn/stillingar", "Kerfisstillingar"],
  ["/kerfisstjorn/vidhald", "Viðhaldsforsendur"],
] as const;

export function AdminNav() {
  const path = usePathname();
  return (
    <nav className={styles.nav} aria-label="Kerfisstjórn">
      {LINKS.map(([href, label]) => (
        <Link
          key={href}
          href={href}
          aria-current={path === href ? "page" : undefined}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
