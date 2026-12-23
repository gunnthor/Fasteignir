// Accuracy of valuations against sale prices, as MASTER_PROMPT §8.3 asks:
// errors in krónur and percent, shares within 5/10/15 % and how often the
// price fell inside the band. Used by the backtest scripts and by the
// follow-up of stored valuations on /kerfisstjorn/verdmat.
import { median } from "./data";

export type Outcome = {
  actual: number;
  central: number | null;
  low: number | null;
  high: number | null;
};

export type Accuracy = {
  tested: number;
  estimated: number;
  meanAbsoluteError: number | null;
  medianAbsoluteError: number | null;
  medianAbsolutePercentageError: number | null;
  within5Percent: number | null;
  within10Percent: number | null;
  within15Percent: number | null;
  medianSignedPercentageError: number | null;
  bandCoverage: number | null;
  // Median width of the band, (high − low) / central: a wider band holds
  // the price more often without being more informative (D38).
  medianBandWidth: number | null;
};

export function accuracy(outcomes: Outcome[]): Accuracy {
  const ok = outcomes.filter(
    (r): r is Outcome & { central: number } =>
      r.central !== null && r.actual > 0,
  );
  const ae = ok.map((r) => Math.abs(r.central - r.actual));
  const ape = ok.map((r) => (Math.abs(r.central - r.actual) / r.actual) * 100);
  const signed = ok.map((r) => ((r.central - r.actual) / r.actual) * 100);
  const share = (n: number) => (ok.length ? n / ok.length : null);
  const banded = ok.filter((r) => r.low !== null && r.high !== null);
  return {
    tested: outcomes.length,
    estimated: ok.length,
    meanAbsoluteError: ok.length
      ? Math.round(ae.reduce((a, b) => a + b, 0) / ok.length)
      : null,
    medianAbsoluteError: ok.length ? Math.round(median(ae)!) : null,
    medianAbsolutePercentageError: median(ape),
    within5Percent: share(ape.filter((e) => e <= 5).length),
    within10Percent: share(ape.filter((e) => e <= 10).length),
    within15Percent: share(ape.filter((e) => e <= 15).length),
    medianSignedPercentageError: median(signed),
    bandCoverage: banded.length
      ? banded.filter((r) => r.actual >= r.low! && r.actual <= r.high!).length /
        banded.length
      : null,
    medianBandWidth: median(banded.map((r) => (r.high! - r.low!) / r.central)),
  };
}
