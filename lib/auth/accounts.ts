// Accounts without Next.js dependencies (used by pages, the worker CLI and tests).
// Invite-only: there is no public sign-up.
import type pg from "pg";
import {
  hashPassword,
  passwordProblem,
  randomToken,
  sha256,
  verifyPassword,
} from "./crypto";

export type Role = "admin" | "user";
export type User = {
  userId: number;
  email: string;
  displayName: string | null;
  role: Role;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
export const normalizeEmail = (e: string) =>
  e.normalize("NFC").trim().toLowerCase();
export const INVITE_DAYS = 7;
export const SESSION_DAYS = 30;

export async function audit(
  db: pg.Pool | pg.ClientBase,
  userId: number | null,
  action: string,
  entityType?: string,
  entityKey?: string,
  detail?: unknown,
) {
  await db.query(
    "INSERT INTO app.audit_log (user_id, action, entity_type, entity_key, detail) VALUES ($1, $2, $3, $4, $5)",
    [
      userId,
      action,
      entityType ?? null,
      entityKey ?? null,
      detail === undefined ? null : JSON.stringify(detail),
    ],
  );
}

export async function createInvitation(
  db: pg.Pool,
  email: string,
  role: Role,
  invitedBy: number | null,
) {
  const address = normalizeEmail(email);
  if (!EMAIL.test(address)) throw Error("Ógilt netfang.");
  const existing = await db.query(
    "SELECT 1 FROM app.users WHERE lower(email) = $1",
    [address],
  );
  if (existing.rowCount) throw Error("Notandi með þetta netfang er þegar til.");
  const token = randomToken();
  await db.query(
    `INSERT INTO app.invitations (token_hash, email, role, invited_by, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))`,
    [sha256(token), address, role, invitedBy, INVITE_DAYS],
  );
  await audit(db, invitedBy, "invite", "email", sha256(address).slice(0, 16), {
    role,
  });
  return token;
}

export async function invitationFor(db: pg.Pool, token: string) {
  const r = await db.query<{ email: string; role: Role }>(
    "SELECT email, role FROM app.invitations WHERE token_hash = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()",
    [sha256(token)],
  );
  return r.rows[0] ?? null;
}

export async function acceptInvitation(
  db: pg.Pool,
  token: string,
  password: string,
  displayName: string | null,
): Promise<User> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const inv = await client.query<{
      invitation_id: number;
      email: string;
      role: Role;
    }>(
      `SELECT invitation_id, email, role FROM app.invitations
       WHERE token_hash = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now() FOR UPDATE`,
      [sha256(token)],
    );
    if (!inv.rowCount) throw Error("Boðið er ógilt eða útrunnið.");
    const { invitation_id, email, role } = inv.rows[0];
    const problem = passwordProblem(password, email);
    if (problem) throw Error(problem);
    const user = await client.query<{ user_id: number }>(
      `INSERT INTO app.users (email, display_name, role, password_hash, password_changed_at) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT DO NOTHING RETURNING user_id`,
      [email, displayName?.trim() || null, role, await hashPassword(password)],
    );
    if (!user.rowCount) throw Error("Notandi með þetta netfang er þegar til.");
    await client.query(
      "UPDATE app.invitations SET accepted_at = now() WHERE invitation_id = $1",
      [invitation_id],
    );
    await audit(client, user.rows[0].user_id, "invitation_accepted");
    await client.query("COMMIT");
    return {
      userId: user.rows[0].user_id,
      email,
      displayName: displayName?.trim() || null,
      role,
    };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

// Ten failures for one address within 15 minutes lock it for those minutes.
export const MAX_FAILURES = 10;

export async function authenticate(
  db: pg.Pool,
  email: string,
  password: string,
): Promise<User | null | "locked"> {
  const address = normalizeEmail(email);
  const key = sha256(`login:${address}`);
  const recent = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM app.login_attempts WHERE key_hash = $1 AND NOT success AND at > now() - interval '15 minutes'",
    [key],
  );
  if (recent.rows[0].n >= MAX_FAILURES) return "locked";
  const r = await db.query<{
    user_id: number;
    email: string;
    display_name: string | null;
    role: Role;
    password_hash: string | null;
    status: string;
  }>(
    "SELECT user_id, email, display_name, role, password_hash, status FROM app.users WHERE lower(email) = $1",
    [address],
  );
  const row = r.rows[0];
  const ok = await verifyPassword(password, row?.password_hash ?? null);
  const success = Boolean(ok && row && row.status === "active");
  await db.query(
    "INSERT INTO app.login_attempts (key_hash, success) VALUES ($1, $2)",
    [key, success],
  );
  await db.query(
    "DELETE FROM app.login_attempts WHERE at < now() - interval '30 days'",
  );
  if (!success || !row) return null;
  await db.query(
    "UPDATE app.users SET last_login_at = now() WHERE user_id = $1",
    [row.user_id],
  );
  return {
    userId: row.user_id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
  };
}

export async function startSession(
  db: pg.Pool,
  userId: number,
  userAgent: string | null,
) {
  const token = randomToken();
  const r = await db.query<{ expires_at: string }>(
    `INSERT INTO app.sessions (session_hash, user_id, expires_at, user_agent) VALUES ($1, $2, now() + make_interval(days => $3), $4)
     RETURNING expires_at`,
    [sha256(token), userId, SESSION_DAYS, userAgent?.slice(0, 200) ?? null],
  );
  await db.query("DELETE FROM app.sessions WHERE expires_at < now()");
  return { token, expiresAt: r.rows[0].expires_at };
}

// The user behind a session token, or null. Sliding expiry, refreshed at most hourly.
export async function userForSession(
  db: pg.Pool,
  token: string | undefined | null,
): Promise<User | null> {
  if (!token || token.length > 100) return null;
  const r = await db.query<{
    user_id: number;
    email: string;
    display_name: string | null;
    role: Role;
    refresh: boolean;
  }>(
    `SELECT u.user_id, u.email, u.display_name, u.role, s.last_seen_at < now() - interval '1 hour' AS refresh
     FROM app.sessions s JOIN app.users u USING (user_id)
     WHERE s.session_hash = $1 AND s.expires_at > now() AND u.status = 'active'`,
    [sha256(token)],
  );
  const row = r.rows[0];
  if (!row) return null;
  if (row.refresh)
    await db.query(
      "UPDATE app.sessions SET last_seen_at = now(), expires_at = now() + make_interval(days => $2) WHERE session_hash = $1",
      [sha256(token), SESSION_DAYS],
    );
  return {
    userId: row.user_id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
  };
}

export async function endSession(
  db: pg.Pool,
  token: string | undefined | null,
) {
  if (token)
    await db.query("DELETE FROM app.sessions WHERE session_hash = $1", [
      sha256(token),
    ]);
}

// ---------------------------------------------------- password resets ----
// No email is sent (D10): an administrator creates a single-use link and
// passes it on, or the operator runs `npm run worker -- reset-link <email>`.
// Only the token's SHA-256 is stored; a new link replaces the user's unused
// ones; using it signs out every session of that user.
export const RESET_HOURS = 24;

export async function createPasswordReset(
  db: pg.Pool,
  userId: number,
  createdBy: number | null,
) {
  const u = await db.query<{ status: string }>(
    "SELECT status FROM app.users WHERE user_id = $1",
    [userId],
  );
  if (!u.rowCount) throw Error("Notandi fannst ekki.");
  if (u.rows[0].status !== "active")
    throw Error("Notandinn er óvirkur. Virkjaðu hann fyrst.");
  const token = randomToken();
  await db.query(
    "DELETE FROM app.password_resets WHERE user_id = $1 AND used_at IS NULL",
    [userId],
  );
  await db.query(
    `INSERT INTO app.password_resets (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(hours => $3))`,
    [sha256(token), userId, RESET_HOURS],
  );
  await audit(db, createdBy, "password_reset_created", "user", String(userId));
  return token;
}

export async function createPasswordResetForEmail(
  db: pg.Pool,
  email: string,
  createdBy: number | null,
) {
  const r = await db.query<{ user_id: number }>(
    "SELECT user_id FROM app.users WHERE lower(email) = $1",
    [normalizeEmail(email)],
  );
  if (!r.rowCount) throw Error("Enginn notandi með þetta netfang.");
  return createPasswordReset(db, r.rows[0].user_id, createdBy);
}

const VALID_RESET = `r.token_hash = $1 AND r.used_at IS NULL AND r.expires_at > now() AND u.status = 'active'`;

export async function passwordResetFor(db: pg.Pool, token: string) {
  if (!token || token.length > 100) return null;
  const r = await db.query<{ email: string }>(
    `SELECT u.email FROM app.password_resets r JOIN app.users u USING (user_id) WHERE ${VALID_RESET}`,
    [sha256(token)],
  );
  return r.rows[0] ?? null;
}

export async function completePasswordReset(
  db: pg.Pool,
  token: string,
  password: string,
): Promise<User> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const r = await client.query<{
      user_id: number;
      email: string;
      display_name: string | null;
      role: Role;
    }>(
      `SELECT u.user_id, u.email, u.display_name, u.role FROM app.password_resets r JOIN app.users u USING (user_id)
       WHERE ${VALID_RESET} FOR UPDATE OF r`,
      [sha256(token)],
    );
    if (!r.rowCount)
      throw Error("Hlekkurinn er ógildur, útrunninn eða þegar notaður.");
    const row = r.rows[0];
    const problem = passwordProblem(password, row.email);
    if (problem) throw Error(problem);
    await client.query(
      "UPDATE app.users SET password_hash = $2, password_changed_at = now() WHERE user_id = $1",
      [row.user_id, await hashPassword(password)],
    );
    await client.query(
      "UPDATE app.password_resets SET used_at = now() WHERE token_hash = $1",
      [sha256(token)],
    );
    await client.query("DELETE FROM app.sessions WHERE user_id = $1", [
      row.user_id,
    ]);
    // A reset also lifts a sign-in lockout of that address.
    await client.query("DELETE FROM app.login_attempts WHERE key_hash = $1", [
      sha256(`login:${normalizeEmail(row.email)}`),
    ]);
    await audit(client, row.user_id, "password_reset_used");
    await client.query("COMMIT");
    return {
      userId: row.user_id,
      email: row.email,
      displayName: row.display_name,
      role: row.role,
    };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

// A signed-in user changes their own password. The current password is
// required; wrong guesses count towards the sign-in lockout. Every other
// session of the user ends; the one given (the caller's) is kept.
export async function changePassword(
  db: pg.Pool,
  userId: number,
  current: string,
  next: string,
  keepSessionToken: string | null,
) {
  const r = await db.query<{ email: string; password_hash: string | null }>(
    "SELECT email, password_hash FROM app.users WHERE user_id = $1 AND status = 'active'",
    [userId],
  );
  if (!r.rowCount) throw Error("Notandi fannst ekki.");
  const { email, password_hash } = r.rows[0];
  const key = sha256(`login:${normalizeEmail(email)}`);
  const recent = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM app.login_attempts WHERE key_hash = $1 AND NOT success AND at > now() - interval '15 minutes'",
    [key],
  );
  if (recent.rows[0].n >= MAX_FAILURES)
    throw Error(
      "Of margar misheppnaðar tilraunir. Reyndu aftur eftir 15 mínútur.",
    );
  if (!(await verifyPassword(current, password_hash))) {
    await db.query(
      "INSERT INTO app.login_attempts (key_hash, success) VALUES ($1, false)",
      [key],
    );
    throw Error("Núverandi lykilorð er rangt.");
  }
  const problem = passwordProblem(next, email);
  if (problem) throw Error(problem);
  if (next === current)
    throw Error("Nýja lykilorðið þarf að vera annað en það gamla.");
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "UPDATE app.users SET password_hash = $2, password_changed_at = now() WHERE user_id = $1",
      [userId, await hashPassword(next)],
    );
    await client.query(
      "DELETE FROM app.sessions WHERE user_id = $1 AND session_hash IS DISTINCT FROM $2",
      [userId, keepSessionToken ? sha256(keepSessionToken) : null],
    );
    await client.query(
      "DELETE FROM app.password_resets WHERE user_id = $1 AND used_at IS NULL",
      [userId],
    );
    await audit(client, userId, "password_changed");
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
