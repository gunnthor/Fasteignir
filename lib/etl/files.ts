// Downloaded source files: input shape, checksums and the local archive.
import { createHash } from "node:crypto";
import type { PostcodeScope } from "./scope";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";

export type FileInput = {
  bytes: Buffer;
  url: string | null;
  retrievedAt: string;
  etag?: string | null;
  lastModified?: string | null;
  archivePath?: string | null;
};

export type LoadOptions = {
  today?: string;
  // Refuse a file with fewer rows than this share of the current rows.
  minShareOfPrevious?: number;
  allowMassRemoval?: boolean;
  minRows?: number;
  // Postcodes to load (lib/etl/scope.ts); default from FASTEIGN_POSTCODES.
  scope?: PostcodeScope;
};

export const sha256 = (b: Buffer) =>
  createHash("sha256").update(b).digest("hex");

export const archiveDir = () =>
  process.env.FASTEIGN_ARCHIVE_DIR ||
  path.join(process.cwd(), "data", "archive");

// Keeps a gzip copy of each distinct download so a batch can be reprocessed
// without downloading it again. Retention: the newest `keep` files plus the
// first file of every month.
export async function archiveFile(
  source: string,
  bytes: Buffer,
  ext: string,
  retrievedAt: string,
  keep = 14,
) {
  const dir = path.join(archiveDir(), source);
  await mkdir(dir, { recursive: true });
  const name = `${retrievedAt.slice(0, 10)}_${sha256(bytes).slice(0, 12)}.${ext}.gz`;
  const file = path.join(dir, name);
  await writeFile(file, gzipSync(bytes, { level: 6 }));
  const files = (await readdir(dir)).filter((f) => f.endsWith(".gz")).sort();
  const firstOfMonth = new Set<string>();
  const monthsSeen = new Set<string>();
  for (const f of files) {
    const month = f.slice(0, 7);
    if (!monthsSeen.has(month)) {
      monthsSeen.add(month);
      firstOfMonth.add(f);
    }
  }
  const newest = new Set(files.slice(-keep));
  for (const f of files)
    if (!newest.has(f) && !firstOfMonth.has(f))
      await rm(path.join(dir, f), { force: true });
  return file;
}
