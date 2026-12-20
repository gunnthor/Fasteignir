// Session cookie handling for pages, server actions and route handlers.
// Authorization is checked here, next to the data, not only in navigation.
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { databaseConfigured, getPool } from "../db/pool";
import {
  endSession,
  startSession,
  userForSession,
  type User,
} from "./accounts";

export const SESSION_COOKIE = "fasteign_session";
const secure = () =>
  process.env.NODE_ENV === "production" &&
  process.env.FASTEIGN_INSECURE_COOKIES !== "1";

export async function beginSession(userId: number) {
  const ua = (await headers()).get("user-agent");
  const { token, expiresAt } = await startSession(getPool(), userId, ua);
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: secure(),
    sameSite: "lax",
    path: "/",
    expires: new Date(expiresAt),
  });
}

export const currentUser = cache(async (): Promise<User | null> => {
  // The cookie is read first, so every page that checks the session renders
  // per request, also in a build made without DATABASE_URL.
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!databaseConfigured()) return null;
  return userForSession(getPool(), token).catch(() => null);
});

// The raw session token of this request (to keep it when other sessions end).
export async function sessionToken() {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}

export async function requireUser(next = "/"): Promise<User> {
  const user = await currentUser();
  if (!user) redirect(`/innskraning?next=${encodeURIComponent(next)}`);
  return user;
}

// Admin pages answer 404 to everyone else, so they do not reveal themselves.
// Every admin page and query calls this itself: a check in a layout does not
// stop the page under it from rendering (client navigation skips the layout).
export async function requireAdmin(): Promise<User> {
  const user = await currentUser();
  if (!user) redirect("/innskraning?next=/kerfisstjorn");
  if (user.role !== "admin") notFound();
  return user;
}

export async function signOut() {
  const store = await cookies();
  await endSession(getPool(), store.get(SESSION_COOKIE)?.value).catch(() => {});
  store.delete(SESSION_COOKIE);
}
