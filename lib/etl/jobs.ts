// Registry of every background job the worker can run (scripts/worker.ts).
import {
  confirmSalesJob,
  listingsJob,
  listingsMatchJob,
} from "./listings/sync";
import { listingDetailsJob } from "./listings/details";
import { notifyGenerateJob, notifySendJob } from "../notify/jobs";
import { opsStatisticsJob } from "./ops-stats";
import { qualityJob } from "./quality";
import type { Job } from "./runner";
import { hagstofaJob } from "./sources/hagstofa";
import { kaupskraJob, stadfangaskraJob } from "./sources/hms-jobs";
import { lukrUnitsJob } from "./sources/lukr-units";
import { valuationsJob } from "../valuation/jobs";
import { valuationBacktestJob } from "../valuation/backtest-job";
import { valuationModelJob } from "../valuation/model-job";

export const JOBS: Job[] = [
  listingsJob,
  listingDetailsJob,
  stadfangaskraJob,
  lukrUnitsJob,
  kaupskraJob,
  confirmSalesJob,
  listingsMatchJob,
  valuationModelJob,
  valuationsJob,
  valuationBacktestJob,
  qualityJob,
  hagstofaJob,
  notifyGenerateJob,
  notifySendJob,
  opsStatisticsJob,
];

export const findJob = (name: string) =>
  JOBS.find((j) => j.name === name) ?? null;
