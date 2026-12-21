// Registry of every background job the worker can run (scripts/worker.ts).
import {
  confirmSalesJob,
  listingsJob,
  listingsMatchJob,
} from "./listings/sync";
import { notifyGenerateJob, notifySendJob } from "../notify/jobs";
import { qualityJob } from "./quality";
import type { Job } from "./runner";
import { hagstofaJob } from "./sources/hagstofa";
import { kaupskraJob, stadfangaskraJob } from "./sources/hms-jobs";
import { valuationsJob } from "../valuation/jobs";

export const JOBS: Job[] = [
  listingsJob,
  stadfangaskraJob,
  kaupskraJob,
  confirmSalesJob,
  listingsMatchJob,
  valuationsJob,
  qualityJob,
  hagstofaJob,
  notifyGenerateJob,
  notifySendJob,
];

export const findJob = (name: string) =>
  JOBS.find((j) => j.name === name) ?? null;
