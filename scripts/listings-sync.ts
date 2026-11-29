// Runs one listing sync and alert cycle with the configured store, providers
// and mailer (the same code path as /api/eignavakt/cron). For local use:
//   EIGNAVAKT_DEV=1 LISTINGS_FIXTURES=1 npm run listings:sync
import { alertCtx, getConfig } from "../lib/eignavakt-config";
import { runCycle } from "../lib/listing-cycle";
import { configuredProviders } from "../lib/listing-providers";

const config = getConfig();
if (!config.store) {
  console.error(`Gagnageymsla er ekki stillt: ${config.missing.join("; ")}`);
  process.exit(1);
}
const providers = configuredProviders();
if (!providers.length)
  console.warn("Engin auglýsingaveita er stillt; aðeins staða er uppfærð.");
runCycle({ store: config.store, providers, alerts: alertCtx() }).then(
  (report) => {
    console.log(JSON.stringify(report, null, 2));
    if (config.missing.length)
      console.warn(`Óvirkt: ${config.missing.join("; ")}`);
  },
);
