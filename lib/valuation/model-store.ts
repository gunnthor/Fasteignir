// The trained tree model of the valuation ensemble (D36; a random forest
// since D37): trained by the worker job valuation_model_train
// (lib/valuation/model-job.ts) on the Kaupskrá rows in the database,
// stored in analytics.valuation_models (migration 0020), read by the worker's
// valuations_refresh and by the site (/verdmat, /eign, /samanburdur).
//
// Without a database, or before the first training, there is no model and
// every estimate is the comparable-sales estimate alone, as before.
import { databaseConfigured, getPool, type Queryable } from "../db/pool";
import type { ForestModel } from "./forest";
import type { GbmModel } from "./gbm";

// The models in use are stored under this name; the boosted trees of D36
// were "gbm-v1", the forest without the assessed forest (D37) "forest-v1"
// (rows kept until pruned, never read again).
export const MODEL_TREES = "forest-v2";
export type TreeModel = GbmModel | ForestModel;
// Retrain when the newest model is this old (the window and the validation
// period move with the date; new sales arrive daily).
export const RETRAIN_DAYS = 7;
// Models kept; older rows are deleted after a training.
export const KEEP_MODELS = 3;

export type StoredModel = {
  id: number;
  trainedOn: string;
  model: TreeModel;
};

export async function latestModel(db: Queryable): Promise<StoredModel | null> {
  const r = await db.query<{
    model_id: string;
    trained_on: string;
    model: TreeModel;
  }>(
    `SELECT model_id, trained_on::text, model FROM analytics.valuation_models
     WHERE name = $1 ORDER BY trained_on DESC, model_id DESC LIMIT 1`,
    [MODEL_TREES],
  );
  const m = r.rows[0];
  return m
    ? { id: Number(m.model_id), trainedOn: m.trained_on, model: m.model }
    : null;
}

// The site's copy, cached for an hour (two forests, about 30 MB of JSON).
let cached: { at: number; model: StoredModel | null } | null = null;
export async function currentModel(): Promise<StoredModel | null> {
  if (!databaseConfigured()) return null;
  if (cached && Date.now() - cached.at < 3_600_000) return cached.model;
  let model: StoredModel | null = null;
  try {
    model = await latestModel(getPool());
  } catch {
    model = null;
  }
  cached = { at: Date.now(), model };
  return model;
}
