// Runtime configuration for listings and Eignavakt, resolved from environment
// variables. Anything missing leaves the feature in an explicit disabled state
// instead of pretending to work. Local development backends require
// EIGNAVAKT_DEV=1 and are refused on a production deployment.
import path from "node:path";
import { fileStore, upstashStore, type Store } from "./eignavakt-store";
import { fileMailer, resendMailer, type Mailer } from "./mailer";
import { devDir, isProductionDeployment } from "./listing-providers";
import type { Ctx } from "./eignavakt";

export type EignavaktConfig = {
  store: Store | null;
  mailer: Mailer | null;
  secret: string | null;
  siteUrl: string;
  cronSecret: string | null;
  // Subscriptions can be created and alerts delivered.
  enabled: boolean;
  // Human-readable reasons the feature is off, for the status endpoint.
  missing: string[];
};

let cached: EignavaktConfig | undefined;
export function getConfig(): EignavaktConfig {
  if (cached) return cached;
  const env = process.env,
    dev = env.EIGNAVAKT_DEV === "1" && !isProductionDeployment(),
    missing: string[] = [];
  const redisUrl = env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL,
    redisToken = env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN;
  const store =
    redisUrl && redisToken
      ? upstashStore(redisUrl, redisToken)
      : dev
        ? fileStore(path.join(process.cwd(), devDir(), "store.json"))
        : null;
  if (!store) missing.push("gagnageymsla (UPSTASH_REDIS_REST_URL/TOKEN)");
  const mailer =
    env.RESEND_API_KEY && env.EIGNAVAKT_FROM
      ? resendMailer(env.RESEND_API_KEY, env.EIGNAVAKT_FROM)
      : dev
        ? fileMailer(path.join(process.cwd(), devDir(), "outbox.json"))
        : null;
  if (!mailer)
    missing.push("tölvupóstþjónusta (RESEND_API_KEY, EIGNAVAKT_FROM)");
  const secret =
    env.EIGNAVAKT_SECRET && env.EIGNAVAKT_SECRET.length >= 32
      ? env.EIGNAVAKT_SECRET
      : dev
        ? "development-only-secret-not-for-production-use"
        : null;
  if (!secret) missing.push("leynilykill (EIGNAVAKT_SECRET, a.m.k. 32 stafir)");
  cached = {
    store,
    mailer,
    secret,
    siteUrl: (
      env.EIGNAVAKT_SITE_URL ||
      (dev ? "http://localhost:3000" : "https://fasteign.gunnthor.is")
    ).replace(/\/$/, ""),
    cronSecret: env.CRON_SECRET || (dev ? "development-cron-secret" : null),
    enabled: Boolean(store && mailer && secret),
    missing,
  };
  return cached;
}

// Everything the subscription and alert code needs, or null when disabled.
export function alertCtx(): Ctx | null {
  const c = getConfig();
  return c.enabled
    ? {
        store: c.store!,
        mailer: c.mailer!,
        secret: c.secret!,
        siteUrl: c.siteUrl,
        now: () => new Date(),
      }
    : null;
}
