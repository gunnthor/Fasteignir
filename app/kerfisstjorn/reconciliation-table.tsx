// Reconciliation results of one run or import batch (Keyrslusaga, Innlestrar).
import styles from "@/components/admin.module.css";
import type { ReconciliationRow } from "@/lib/admin/queries";
import { num } from "@/lib/format";

export function ReconciliationTable({ rows }: { rows: ReconciliationRow[] }) {
  return (
    <div className={styles.scroll}>
      <table className={styles.table} data-testid="reconciliation">
        <thead>
          <tr>
            <th>Athugun</th>
            <th className="num">Vinstri</th>
            <th className="num">Hægri</th>
            <th className="num">Vænt frávik</th>
            <th>Niðurstaða</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c, i) => (
            <tr key={i}>
              <td className={styles.mono}>{c.check_code}</td>
              <td className="num">
                {c.left_label}: {num(Number(c.left_count))}
              </td>
              <td className="num">
                {c.right_label}: {num(Number(c.right_count))}
              </td>
              <td className="num">{num(Number(c.expected_difference))}</td>
              <td>
                <span
                  className={`${styles.status} ${c.passed ? styles.ok : styles.bad}`}
                >
                  {c.passed ? "Stemmir" : "Stemmir ekki"}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
