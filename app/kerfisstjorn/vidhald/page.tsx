import styles from "@/components/admin.module.css";
import { dateTime } from "@/lib/admin/format";
import { assumptionOverrides } from "@/lib/admin/queries";
import { requireAdmin } from "@/lib/auth/session";
import {
  DEFAULT_ASSUMPTIONS,
  type Assumption,
} from "@/lib/maintenance-assumptions";
import { resetAssumptionAction } from "../actions";
import { AssumptionForm } from "./assumption-form";

export default async function MaintenanceAssumptionsPage() {
  await requireAdmin();
  const overrides = await assumptionOverrides();
  const byName = new Map(overrides.map((o) => [o.component, o]));
  return (
    <>
      <h1>Viðhaldsforsendur</h1>
      <p>
        Endingartímar sem viðhaldsáætlunin (/vidhald) býður notendum sem viðmið.
        Sjálfgefnu gildin eru almennar forsendur, ekki staðfestar íslenskar
        tölur. Skráðu heimild og veldu „Staðfest heimild“ aðeins þegar talan
        kemur úr nafngreindri heimild. Viðmiðin breyta engri vistaðri áætlun;
        notendur velja sjálfir að nota þau.
      </p>
      <div className={styles.scroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Byggingarhluti</th>
              <th>Ending (ár)</th>
              <th>Breyta: minnsta, dæmigerð, mesta, grundvöllur, heimild</th>
              <th>Síðast breytt</th>
            </tr>
          </thead>
          <tbody>
            {DEFAULT_ASSUMPTIONS.map((d) => {
              const o = byName.get(d.component);
              const current: Assumption = o
                ? {
                    component: o.component,
                    min: o.life_min,
                    typical: o.life_typical,
                    max: o.life_max,
                    basis: o.basis,
                    source: o.source,
                    ...(o.note ? { note: o.note } : {}),
                  }
                : d;
              return (
                <tr key={d.component}>
                  <td>
                    <strong>{d.component}</strong>
                    <br />
                    <small>
                      {o
                        ? o.basis === "verified"
                          ? "Staðfest heimild"
                          : "Breytt forsenda"
                        : "Sjálfgefin forsenda"}
                    </small>
                  </td>
                  <td className="num">
                    {current.min}–{current.max} ({current.typical})
                  </td>
                  <td>
                    <AssumptionForm a={current} />
                  </td>
                  <td>
                    {o ? (
                      <>
                        {dateTime(o.updated_at)}
                        {o.updated_by_email && (
                          <>
                            <br />
                            <small>{o.updated_by_email}</small>
                          </>
                        )}
                        <form action={resetAssumptionAction}>
                          <input
                            type="hidden"
                            name="component"
                            value={d.component}
                          />
                          <button className={styles.small}>
                            Nota sjálfgefið
                          </button>
                        </form>
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
