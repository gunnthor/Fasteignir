import Link from "next/link";
import styles from "@/components/admin.module.css";
import { dateTime } from "@/lib/admin/format";
import { issues, issueSummary } from "@/lib/admin/queries";
import { num } from "@/lib/format";
import { requireAdmin } from "@/lib/auth/session";
import { setIssueStatus } from "../actions";

type Props = { searchParams: Promise<{ athugun?: string }> };
const SEVERITY: Record<string, string> = {
  info: "Upplýsingar",
  warning: "Viðvörun",
  error: "Villa",
};

export default async function QualityPage({ searchParams }: Props) {
  await requireAdmin();
  const check = (await searchParams).athugun?.slice(0, 80) ?? null;
  const [summary, list] = await Promise.all([
    issueSummary(),
    check ? issues(check) : Promise.resolve(null),
  ]);
  return (
    <>
      <h1>Gagnagæði</h1>
      <p>
        Athuganir keyra daglega eftir innlestur. Mál sem hverfa úr gögnunum
        lokast sjálfkrafa; „samþykkt“ mál eru þekkt frávik sem ekki þarf að
        laga.
      </p>
      <div className={styles.scroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Athugun</th>
              <th>Alvarleiki</th>
              <th className="num">Opin</th>
              <th className="num">Samþykkt</th>
              <th>Síðast greint</th>
            </tr>
          </thead>
          <tbody>
            {summary.map((s) => (
              <tr key={s.check_code}>
                <td>
                  <Link
                    href={`/kerfisstjorn/gagnagaedi?athugun=${s.check_code}`}
                    className={styles.mono}
                  >
                    {s.check_code}
                  </Link>
                  <br />
                  <small>{s.description}</small>
                </td>
                <td>{SEVERITY[s.severity] ?? s.severity}</td>
                <td className="num">{num(s.open)}</td>
                <td className="num">{num(s.accepted)}</td>
                <td>{dateTime(s.last_run_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {list && (
        <>
          <h2>
            {check} ({list.length === 200 ? "fyrstu 200" : num(list.length)})
          </h2>
          <div className={styles.scroll}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Eining</th>
                  <th>Lýsing</th>
                  <th>Fyrst greint</th>
                  <th>Staða</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((i) => (
                  <tr key={i.issue_id}>
                    <td className={styles.mono}>
                      {i.entity_type === "property_unit" ? (
                        <Link href={`/eign/${i.entity_key}`}>
                          {i.entity_key}
                        </Link>
                      ) : (
                        `${i.entity_type} ${i.entity_key}`
                      )}
                    </td>
                    <td>{i.message}</td>
                    <td>{dateTime(i.first_detected_at)}</td>
                    <td>{i.status === "accepted" ? "Samþykkt" : "Opið"}</td>
                    <td>
                      <form action={setIssueStatus} className={styles.inline}>
                        <input type="hidden" name="issue" value={i.issue_id} />
                        {i.status === "open" ? (
                          <button
                            className={styles.small}
                            name="status"
                            value="accepted"
                          >
                            Samþykkja frávik
                          </button>
                        ) : (
                          <button
                            className={styles.small}
                            name="status"
                            value="open"
                          >
                            Opna aftur
                          </button>
                        )}
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
