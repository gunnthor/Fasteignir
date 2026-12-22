"use server";
// Every action re-checks the admin role on the server and writes the audit log.
import { refresh } from "next/cache";
import {
  resetAssumption,
  setSourceEnabled,
  updateAssumption,
  updateJobDefinition,
  updateSetting,
} from "@/lib/admin/operations";
import {
  audit,
  createInvitation,
  createPasswordReset,
} from "@/lib/auth/accounts";
import { requireAdmin } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";
import { adminAddClaim, reviewClaim } from "@/lib/app/renovations";

const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function requestJob(form: FormData) {
  const admin = await requireAdmin();
  const job = text(form, "job");
  const dryRun = form.get("dryRun") === "1";
  // force: run even when the job would skip (valuation_model_train retrains
  // a model younger than a week).
  const force = form.get("force") === "1";
  await getPool().query(
    `INSERT INTO ops.job_requests (job_name, params, requested_by)
     SELECT job_name, $2, $3 FROM ops.job_definitions WHERE job_name = $1
       AND NOT EXISTS (SELECT 1 FROM ops.job_requests WHERE job_name = $1 AND status IN ('pending', 'started'))`,
    [
      job,
      JSON.stringify({
        ...(dryRun ? { dryRun: true } : {}),
        ...(force ? { force: true } : {}),
      }),
      `user:${admin.userId}`,
    ],
  );
  await audit(getPool(), admin.userId, "job_requested", "job", job, {
    dryRun,
    force,
  });
  refresh();
}

export async function setJobEnabled(form: FormData) {
  const admin = await requireAdmin();
  const job = text(form, "job"),
    enabled = form.get("enabled") === "1";
  await getPool().query(
    "UPDATE ops.job_definitions SET enabled = $2 WHERE job_name = $1",
    [job, enabled],
  );
  await audit(
    getPool(),
    admin.userId,
    enabled ? "job_enabled" : "job_disabled",
    "job",
    job,
  );
  refresh();
}

export async function setIssueStatus(form: FormData) {
  const admin = await requireAdmin();
  const id = Number(text(form, "issue")),
    status = text(form, "status");
  if (
    !Number.isInteger(id) ||
    !["open", "accepted", "resolved"].includes(status)
  )
    return;
  await getPool().query(
    "UPDATE ops.data_quality_issues SET status = $2, resolved_at = CASE WHEN $2 = 'open' THEN NULL ELSE now() END WHERE issue_id = $1",
    [id, status],
  );
  await audit(
    getPool(),
    admin.userId,
    `issue_${status}`,
    "dq_issue",
    String(id),
  );
  refresh();
}

// Accept one candidate for a listing (unit or address) or reject them all.
export async function reviewListing(form: FormData) {
  const admin = await requireAdmin();
  const listingId = Number(text(form, "listing"));
  const candidateId = Number(text(form, "candidate"));
  const decision = text(form, "decision");
  if (!Number.isInteger(listingId)) return;
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    if (decision === "accept" && Number.isInteger(candidateId)) {
      const c = await client.query<{ target_type: string; target_key: string }>(
        "SELECT target_type, target_key FROM staging.match_candidates WHERE candidate_id = $1 AND source_type = 'listing' AND source_key = $2",
        [candidateId, String(listingId)],
      );
      if (!c.rowCount) throw Error("Tillaga fannst ekki");
      const { target_type, target_key } = c.rows[0];
      const unit =
        target_type === "property_unit"
          ? (
              await client.query<{ heinum: string | null }>(
                "SELECT heinum FROM core.property_units WHERE fastnum = $1",
                [target_key],
              )
            ).rows[0]
          : null;
      await client.query(
        `UPDATE core.listings SET match_status = 'accepted', match_method = 'manual', match_confidence = 1, matched_at = now(),
           fastnum = $2, heinum = coalesce($3, heinum),
           property_key = CASE WHEN $2::text IS NOT NULL THEN 'fn:' || $2 ELSE property_key END, updated_at = now()
         WHERE listing_id = $1`,
        [
          listingId,
          target_type === "property_unit" ? target_key : null,
          target_type === "address" ? target_key : (unit?.heinum ?? null),
        ],
      );
      await client.query(
        `UPDATE staging.match_candidates SET status = CASE WHEN candidate_id = $2 THEN 'accepted' ELSE 'superseded' END,
           reviewed_at = now(), reviewed_by = $3 WHERE source_type = 'listing' AND source_key = $1 AND status = 'pending_review'`,
        [String(listingId), candidateId, `user:${admin.userId}`],
      );
    } else if (decision === "reject") {
      await client.query(
        "UPDATE core.listings SET match_status = 'rejected', fastnum = NULL, matched_at = now(), updated_at = now() WHERE listing_id = $1",
        [listingId],
      );
      await client.query(
        `UPDATE staging.match_candidates SET status = 'rejected', reviewed_at = now(), reviewed_by = $2
         WHERE source_type = 'listing' AND source_key = $1 AND status = 'pending_review'`,
        [String(listingId), `user:${admin.userId}`],
      );
    } else throw Error("Óþekkt ákvörðun");
    await audit(
      client,
      admin.userId,
      `match_${decision}`,
      "listing",
      String(listingId),
      { candidateId: candidateId || null },
    );
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  refresh();
}

export type InviteState = { error?: string; link?: string } | undefined;

const siteBase = () =>
  (process.env.FASTEIGN_SITE_URL ?? "https://fasteign.gunnthor.is").replace(
    /\/$/u,
    "",
  );

// The link is shown once to the administrator, who passes it on. No email is
// sent from here (no mail service is configured for accounts).
export async function invite(
  _: InviteState,
  form: FormData,
): Promise<InviteState> {
  const admin = await requireAdmin();
  try {
    const token = await createInvitation(
      getPool(),
      text(form, "email"),
      text(form, "role") === "admin" ? "admin" : "user",
      admin.userId,
    );
    return { link: `${siteBase()}/innskraning/bod/${token}` };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function revokeInvitation(form: FormData) {
  const admin = await requireAdmin();
  const id = Number(text(form, "invitation"));
  await getPool().query(
    "UPDATE app.invitations SET revoked_at = now() WHERE invitation_id = $1 AND accepted_at IS NULL",
    [id],
  );
  await audit(
    getPool(),
    admin.userId,
    "invitation_revoked",
    "invitation",
    String(id),
  );
  refresh();
}

export async function setUserStatus(form: FormData) {
  const admin = await requireAdmin();
  const id = Number(text(form, "user")),
    status = text(form, "status");
  if (id === admin.userId || !["active", "disabled"].includes(status)) return;
  await getPool().query("UPDATE app.users SET status = $2 WHERE user_id = $1", [
    id,
    status,
  ]);
  if (status === "disabled")
    await getPool().query("DELETE FROM app.sessions WHERE user_id = $1", [id]);
  await audit(getPool(), admin.userId, `user_${status}`, "user", String(id));
  refresh();
}

// A single-use password reset link for one user (D10: no email is sent).
export async function createResetLink(
  _: InviteState,
  form: FormData,
): Promise<InviteState> {
  const admin = await requireAdmin();
  const id = Number(text(form, "user"));
  if (!Number.isInteger(id)) return { error: "Ógildur notandi." };
  try {
    const token = await createPasswordReset(getPool(), id, admin.userId);
    refresh();
    return { link: `${siteBase()}/innskraning/endurstilla/${token}` };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export type SaveState = { error?: string; ok?: string } | undefined;

export async function saveSetting(
  _: SaveState,
  form: FormData,
): Promise<SaveState> {
  const admin = await requireAdmin();
  try {
    const r = await updateSetting(
      getPool(),
      admin.userId,
      text(form, "key"),
      String(form.get("value") ?? ""),
    );
    refresh();
    return { ok: r.changed ? "Vistað." : "Óbreytt." };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function saveJobSchedule(
  _: SaveState,
  form: FormData,
): Promise<SaveState> {
  const admin = await requireAdmin();
  try {
    const r = await updateJobDefinition(
      getPool(),
      admin.userId,
      text(form, "job"),
      {
        enabled: form.get("enabled") as string | null,
        frequency: text(form, "frequency"),
        timeoutMinutes: text(form, "timeout"),
        maxAttempts: text(form, "attempts"),
      },
    );
    refresh();
    return { ok: r.changed ? "Vistað." : "Óbreytt." };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function setSourceEnabledAction(form: FormData) {
  const admin = await requireAdmin();
  await setSourceEnabled(
    getPool(),
    admin.userId,
    text(form, "source"),
    form.get("enabled") === "1",
  );
  refresh();
}

export async function saveAssumption(
  _: SaveState,
  form: FormData,
): Promise<SaveState> {
  const admin = await requireAdmin();
  try {
    await updateAssumption(getPool(), admin.userId, {
      component: text(form, "component"),
      min: text(form, "min"),
      typical: text(form, "typical"),
      max: text(form, "max"),
      basis: text(form, "basis"),
      source: text(form, "source"),
      note: text(form, "note"),
    });
    refresh();
    return { ok: "Vistað." };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function resetAssumptionAction(form: FormData) {
  const admin = await requireAdmin();
  await resetAssumption(getPool(), admin.userId, text(form, "component"));
  refresh();
}

// Framkvæmdasaga review (D29): verify, reject or flag a claim.
export async function reviewRenovationAction(form: FormData) {
  const admin = await requireAdmin();
  const id = Number(text(form, "id"));
  const status = text(form, "status");
  const r = await reviewClaim(
    getPool(),
    admin.userId,
    id,
    status,
    text(form, "note"),
  );
  if (!r.ok) return;
  await audit(
    getPool(),
    admin.userId,
    `renovation_${status}`,
    "renovation",
    String(id),
  );
  refresh();
}

// A fact from a building permit or other record, or a correction of a claim.
export async function addRenovationAdminAction(
  _: SaveState,
  form: FormData,
): Promise<SaveState> {
  const admin = await requireAdmin();
  const supersedes = Number(text(form, "supersedes"));
  const r = await adminAddClaim(
    getPool(),
    admin.userId,
    text(form, "fastnum"),
    {
      component: text(form, "component"),
      action: text(form, "action"),
      stage: text(form, "stage"),
      extent: text(form, "extent"),
      scope: text(form, "scope"),
      yearFrom: text(form, "yearFrom"),
      yearTo: text(form, "yearTo"),
      sourceDate: text(form, "date"),
      source: text(form, "source"),
      label: text(form, "label"),
      supersedes:
        Number.isInteger(supersedes) && supersedes > 0 ? supersedes : null,
    },
  );
  if (!r.ok) return { error: r.error };
  await audit(
    getPool(),
    admin.userId,
    "renovation_added",
    "renovation",
    String(r.value),
    {
      supersedes:
        Number.isInteger(supersedes) && supersedes > 0 ? supersedes : null,
    },
  );
  refresh();
  return { ok: `Færsla #${r.value} skráð og staðfest.` };
}

// Tilkynningar: send a failed e-mail again on the next notifications_send run,
// or stop trying. Only failed or pending messages can change; a sent one never.
export async function outboxAction(form: FormData) {
  const admin = await requireAdmin();
  const id = Number(text(form, "id"));
  const op = text(form, "op");
  if (!Number.isSafeInteger(id) || (op !== "retry" && op !== "suppress"))
    return;
  const r = await getPool().query(
    op === "retry"
      ? `UPDATE app.notification_outbox SET status = 'pending', next_attempt_at = now()
         WHERE outbox_id = $1 AND status = 'failed'`
      : `UPDATE app.notification_outbox SET status = 'suppressed'
         WHERE outbox_id = $1 AND status IN ('failed', 'pending')`,
    [id],
  );
  if (!r.rowCount) return;
  await audit(
    getPool(),
    admin.userId,
    op === "retry" ? "outbox_retry" : "outbox_suppressed",
    "outbox",
    String(id),
  );
  refresh();
}
