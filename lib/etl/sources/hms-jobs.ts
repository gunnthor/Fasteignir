// Scheduled jobs for the HMS registers: download (conditional, polite),
// archive, load. A local file can be passed instead (manual import/backfill).
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { archiveFile } from "../files";
import { politeFetch } from "../http";
import type { Job, JobContext } from "../runner";
import { postcodeScope, SCOPE_WATERMARK } from "../scope";
import { KAUPSKRA_URL, loadKaupskra, SOURCE as KAUPSKRA } from "./kaupskra";
import {
  loadStadfangaskra,
  SOURCE as STADFANG,
  STADFANGASKRA_URL,
} from "./stadfangaskra";

async function sourceConfig(ctx: JobContext, source: string) {
  const r = await ctx.db.query<{
    min_request_interval_ms: number;
    config: Record<string, unknown>;
    enabled: boolean;
  }>(
    "SELECT min_request_interval_ms, config, enabled FROM ops.data_sources WHERE source_code = $1",
    [source],
  );
  if (!r.rowCount)
    throw Error(`Gagnalind ${source} er ekki skráð (ops.data_sources)`);
  return r.rows[0];
}

// Returns the file to load, or null when the source reports no change.
async function obtain(
  ctx: JobContext,
  source: string,
  defaultUrl: string,
  ext: string,
) {
  const file = typeof ctx.params.file === "string" ? ctx.params.file : null;
  if (file) {
    let bytes = await readFile(file);
    if (file.endsWith(".gz")) bytes = gunzipSync(bytes);
    await ctx.log("info", "Hleð staðbundinni skrá", {
      file,
      bytes: bytes.length,
    });
    return {
      bytes,
      url: null,
      retrievedAt: new Date().toISOString(),
      archivePath: file,
    };
  }
  const cfg = await sourceConfig(ctx, source);
  const url = typeof cfg.config.url === "string" ? cfg.config.url : defaultUrl;
  // A changed postcode scope needs the whole file again, even if unchanged.
  const force =
    ctx.params.force === true ||
    (await ctx.getWatermark(SCOPE_WATERMARK)) !== postcodeScope().spec;
  const res = await politeFetch(url, {
    minIntervalMs: cfg.min_request_interval_ms,
    etag: force ? null : await ctx.getWatermark("etag"),
    lastModified: force ? null : await ctx.getWatermark("last_modified"),
    signal: ctx.signal,
    timeoutMs: 300_000,
  });
  if (res.notModified) {
    await ctx.log("info", "Heimild óbreytt (HTTP 304)", { url });
    return null;
  }
  const retrievedAt = new Date().toISOString();
  const archivePath = ctx.dryRun
    ? null
    : await archiveFile(source, res.body, ext, retrievedAt).catch(async (e) => {
        await ctx.log("warn", "Ekki tókst að vista afrit af skrá", {
          error: (e as Error).message,
        });
        return null;
      });
  await ctx.log("info", "Skrá sótt", {
    url,
    bytes: res.body.length,
    etag: res.etag,
    lastModified: res.lastModified,
  });
  return {
    bytes: res.body,
    url,
    retrievedAt,
    etag: res.etag,
    lastModified: res.lastModified,
    archivePath,
  };
}

export const kaupskraJob: Job = {
  name: "hms_kaupskra_import",
  description:
    "Kaupskrá fasteigna frá HMS: sækir heildarskrá, ber saman við fyrri útgáfu og uppfærir sölur, eignir og fasteignamat.",
  source: KAUPSKRA,
  frequency: "daily",
  runOrder: 20,
  async run(ctx) {
    const input = await obtain(ctx, KAUPSKRA, KAUPSKRA_URL, "csv");
    if (!input) return { status: "skipped", message: "Óbreytt heimild" };
    const r = await loadKaupskra(ctx, input, {
      allowMassRemoval: ctx.params.allowMassRemoval === true,
      minRows: Number(ctx.params.minRows ?? 100_000),
    });
    return r.status === "skipped"
      ? { status: "skipped", message: "Sama skrá og áður" }
      : undefined;
  },
};

export const stadfangaskraJob: Job = {
  name: "hms_stadfangaskra_import",
  description:
    "Staðfangaskrá HMS: heimilisföng, lóðir (landnúmer), hnit og samheiti; tengir eignir við byggingar.",
  source: STADFANG,
  frequency: "weekly",
  runOrder: 10,
  async run(ctx) {
    const input = await obtain(ctx, STADFANG, STADFANGASKRA_URL, "csv");
    if (!input) return { status: "skipped", message: "Óbreytt heimild" };
    const r = await loadStadfangaskra(ctx, input, {
      allowMassRemoval: ctx.params.allowMassRemoval === true,
    });
    return r.status === "skipped"
      ? { status: "skipped", message: "Sama skrá og áður" }
      : undefined;
  },
};
