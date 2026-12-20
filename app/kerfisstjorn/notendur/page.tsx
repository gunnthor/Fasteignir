import styles from "@/components/admin.module.css";
import { dateTime } from "@/lib/admin/format";
import { invitations, users } from "@/lib/admin/queries";
import { requireAdmin } from "@/lib/auth/session";
import { revokeInvitation, setUserStatus } from "../actions";
import { InviteForm } from "./invite-form";
import { ResetLinkForm } from "./reset-form";

export default async function UsersPage() {
  const me = await requireAdmin();
  const [us, invs] = await Promise.all([users(), invitations()]);
  return (
    <>
      <h1>Notendur</h1>
      <InviteForm />
      <div className={styles.scroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Netfang</th>
              <th>Nafn</th>
              <th>Hlutverk</th>
              <th>Staða</th>
              <th>Stofnaður</th>
              <th>Síðast inni</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {us.map((u) => (
              <tr key={u.user_id}>
                <td>{u.email}</td>
                <td>{u.display_name ?? "—"}</td>
                <td>{u.role === "admin" ? "Kerfisstjóri" : "Notandi"}</td>
                <td>{u.status === "active" ? "Virkur" : "Óvirkur"}</td>
                <td>{dateTime(u.created_at)}</td>
                <td>{dateTime(u.last_login_at)}</td>
                <td>
                  {u.status === "active" && (
                    <ResetLinkForm userId={u.user_id} email={u.email} />
                  )}
                  {u.reset_expires_at && (
                    <small>
                      Opinn hlekkur gildir til {dateTime(u.reset_expires_at)}
                    </small>
                  )}
                  {u.user_id !== me.userId && (
                    <form action={setUserStatus} className={styles.inline}>
                      <input type="hidden" name="user" value={u.user_id} />
                      <button
                        className={styles.small}
                        name="status"
                        value={u.status === "active" ? "disabled" : "active"}
                      >
                        {u.status === "active" ? "Gera óvirkan" : "Virkja"}
                      </button>
                    </form>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h2>Boð</h2>
      <div className={styles.scroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Netfang</th>
              <th>Hlutverk</th>
              <th>Búið til</th>
              <th>Staða</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {invs.map((i) => {
              const state = i.accepted_at
                ? "Samþykkt"
                : i.revoked_at
                  ? "Afturkallað"
                  : new Date(i.expires_at) < new Date()
                    ? "Útrunnið"
                    : "Opið";
              return (
                <tr key={i.invitation_id}>
                  <td>{i.email}</td>
                  <td>{i.role === "admin" ? "Kerfisstjóri" : "Notandi"}</td>
                  <td>{dateTime(i.created_at)}</td>
                  <td>{state}</td>
                  <td>
                    {state === "Opið" && (
                      <form action={revokeInvitation} className={styles.inline}>
                        <input
                          type="hidden"
                          name="invitation"
                          value={i.invitation_id}
                        />
                        <button className={styles.small}>Afturkalla</button>
                      </form>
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
