// Offline file import. No mailer, subscriber matching or network providers.
import { getConfig } from "../lib/eignavakt-config";
import { memoryStore } from "../lib/eignavakt-store";
import { runCycle } from "../lib/listing-cycle";
import { manualProvider } from "../lib/listing-manual";
import { loadSnapshot, saveSnapshot } from "../lib/listing-store";

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--apply"))
    throw Error("Leyfilegur valkostur er --apply.");
  if (!manualProvider.configured())
    throw Error("Stilla þarf LISTINGS_MANUAL_FILE og LISTINGS_MANUAL_LICENSED.");
  const apply = args.includes("--apply");
  const configured = getConfig().store;
  if (apply && !configured) throw Error("Gagnageymsla er óvirk.");
  const store = apply ? configured! : memoryStore();
  if (!apply && configured) {
    const current = await loadSnapshot(configured);
    if (current) await saveSnapshot(store, current);
  }
  const report = await runCycle({store, providers:[manualProvider], alerts:null, isolated:true});
  const snapshot = await loadSnapshot(store);
  const listings = snapshot?.listings.filter(l => l.provider === manualProvider.info.id) ?? [];
  console.log(JSON.stringify({
    dryRun:!apply, ...report, records:listings.length,
    claims:listings.reduce((n,l) => n + (l.renovations?.length ?? 0), 0),
  },null,2));
  if (!report.providers[0]?.accepted) process.exitCode = 1;
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "Villa við innlestur.");
  process.exitCode = 1;
});
