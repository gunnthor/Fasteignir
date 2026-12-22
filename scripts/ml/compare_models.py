"""Random forest, LightGBM and CatBoost on the site's training rows (§8.3, D37).

Reads data/evaluation/ml/quarter-*.csv written by
`scripts/evaluate-ml.ts export` and writes predictions-*.csv and
python-info.json next to them; `scripts/evaluate-ml.ts report` scores them
against the comparables and the site's own boosted trees.

Protocol per quarter, the same as lib/valuation/gbm.ts trainModel:
- fit on the "fit" rows, validate on the last 6 months ("val");
- boosting: the number of iterations is the one with the lowest validation
  loss (early stopping, patience 200, cap 5000); random forest: fixed size;
- band: 10th and 90th percentile of the validation residuals (log);
- refit on fit + val with that number of iterations, then predict the
  quarter's sales: exp(prediction + log index level) * area.

Hyperparameters are fixed here, before looking at the test quarters: the
site's trees' settings where they have an equivalent (learning rate 0.05,
at least 40 sales per leaf, L2 1, row subsampling 0.8, 64 bins), library
defaults otherwise. Seeds come from the export (1000 + quarter number).

Usage: .venv-ml/Scripts/python scripts/ml/compare_models.py
"""

import csv
import json
import math
import sys
import time
from pathlib import Path

import catboost
import lightgbm
import numpy as np
import sklearn
from catboost import CatBoostRegressor, Pool
from lightgbm import LGBMRegressor
from sklearn.ensemble import RandomForestRegressor

DIR = Path("data/evaluation/ml")
PATIENCE = 200
MAX_ITERATIONS = 5000

LIGHTGBM = dict(
    objective="regression",
    learning_rate=0.05,
    num_leaves=31,
    min_child_samples=40,
    reg_lambda=1.0,
    subsample=0.8,
    subsample_freq=1,
    max_bin=63,
    deterministic=True,
    force_row_wise=True,
    verbose=-1,
)
CATBOOST = dict(
    loss_function="RMSE",
    learning_rate=0.05,
    depth=6,
    l2_leaf_reg=3.0,
    min_data_in_leaf=40,
    border_count=64,
    verbose=0,
    allow_writing_files=False,
)
RANDOM_FOREST = dict(
    n_estimators=500,
    min_samples_leaf=5,
    max_features=0.5,
    n_jobs=-1,
)


def read_quarter(path):
    with open(path, newline="", encoding="utf-8") as f:
        rows = list(csv.reader(f))
    header, body = rows[0], rows[1:]
    col = {name: i for i, name in enumerate(header)}
    features = header[col["id"] + 1 : col["postcode"]]

    def part(split):
        r = [x for x in body if x[col["split"]] == split]
        X = np.array([[float(x[col[f]]) for f in features] for x in r])
        postcode = [x[col["postcode"]] for x in r]
        ids = [x[col["id"]] for x in r]
        y = np.array([float(x[col["y"]]) for x in r]) if split != "test" else None
        area = np.array([float(x[col["area"]]) for x in r])
        level = (
            np.array([float(x[col["log_level"]]) for x in r])
            if split == "test"
            else None
        )
        return dict(X=X, postcode=postcode, ids=ids, y=y, area=area, level=level)

    return features, part("fit"), part("val"), part("test")


def band_of(residuals):
    return [float(np.quantile(residuals, 0.1)), float(np.quantile(residuals, 0.9))]


def mdape(residuals):
    return float(np.median(np.abs(np.expm1(residuals)) * 100))


def lightgbm_model(fit, val, test, seed):
    probe = LGBMRegressor(**LIGHTGBM, n_estimators=MAX_ITERATIONS, random_state=seed)
    probe.fit(
        fit["X"],
        fit["y"],
        eval_set=[(val["X"], val["y"])],
        callbacks=[lightgbm.early_stopping(PATIENCE, verbose=False)],
    )
    iterations = int(probe.best_iteration_ or MAX_ITERATIONS)
    residuals = val["y"] - probe.predict(val["X"], num_iteration=iterations)
    full = LGBMRegressor(**LIGHTGBM, n_estimators=iterations, random_state=seed + 1)
    full.fit(np.vstack([fit["X"], val["X"]]), np.concatenate([fit["y"], val["y"]]))
    return full.predict(test["X"]), residuals, {"iterations": iterations}


def catboost_pool(part, with_postcode, label=True):
    if not with_postcode:
        return Pool(part["X"], part["y"] if label else None)
    data = [list(x) + [p] for x, p in zip(part["X"].tolist(), part["postcode"])]
    return Pool(
        data, part["y"] if label else None, cat_features=[part["X"].shape[1]]
    )


def catboost_model(with_postcode):
    def run(fit, val, test, seed):
        probe = CatBoostRegressor(
            **CATBOOST,
            iterations=MAX_ITERATIONS,
            random_seed=seed,
            od_type="Iter",
            od_wait=PATIENCE,
            use_best_model=True,
        )
        probe.fit(
            catboost_pool(fit, with_postcode),
            eval_set=catboost_pool(val, with_postcode),
        )
        iterations = int(probe.get_best_iteration()) + 1
        residuals = val["y"] - probe.predict(catboost_pool(val, with_postcode))
        both = dict(
            X=np.vstack([fit["X"], val["X"]]),
            y=np.concatenate([fit["y"], val["y"]]),
            postcode=fit["postcode"] + val["postcode"],
        )
        full = CatBoostRegressor(**CATBOOST, iterations=iterations, random_seed=seed + 1)
        full.fit(catboost_pool(both, with_postcode))
        prediction = full.predict(catboost_pool(test, with_postcode, label=False))
        return prediction, residuals, {"iterations": iterations}

    return run


def random_forest_model(fit, val, test, seed):
    probe = RandomForestRegressor(**RANDOM_FOREST, random_state=seed)
    probe.fit(fit["X"], fit["y"])
    residuals = val["y"] - probe.predict(val["X"])
    full = RandomForestRegressor(**RANDOM_FOREST, random_state=seed + 1)
    full.fit(np.vstack([fit["X"], val["X"]]), np.concatenate([fit["y"], val["y"]]))
    return full.predict(test["X"]), residuals, {"trees": RANDOM_FOREST["n_estimators"]}


LEARNERS = {
    "lightgbm": lightgbm_model,
    "catboost": catboost_model(False),
    "catboost_postcode": catboost_model(True),
    "random_forest": random_forest_model,
}


def main():
    info = json.loads((DIR / "test.json").read_text(encoding="utf-8"))
    out = {
        "versions": {
            "python": sys.version.split()[0],
            "numpy": np.__version__,
            "scikit-learn": sklearn.__version__,
            "lightgbm": lightgbm.__version__,
            "catboost": catboost.__version__,
        },
        "params": {
            "lightgbm": {**LIGHTGBM, "max_iterations": MAX_ITERATIONS, "patience": PATIENCE},
            "catboost": {**CATBOOST, "max_iterations": MAX_ITERATIONS, "patience": PATIENCE},
            "catboost_postcode": {**CATBOOST, "cat_features": ["postcode"]},
            "random_forest": RANDOM_FOREST,
        },
        "quarters": {},
    }
    for q in info["quarters"]:
        features, fit, val, test = read_quarter(DIR / f"quarter-{q}.csv")
        seed = info["quarterInfo"][q]["seed"]
        lines = [["id", "model", "central", "low", "high"]]
        out["quarters"][q] = {}
        for name, learner in LEARNERS.items():
            started = time.perf_counter()
            prediction, residuals, extra = learner(fit, val, test, seed)
            band = band_of(residuals)
            central = np.exp(prediction + test["level"]) * test["area"]
            for i, c in zip(test["ids"], central):
                lines.append(
                    [
                        i,
                        name,
                        f"{c:.0f}",
                        f"{c * math.exp(band[0]):.0f}",
                        f"{c * math.exp(band[1]):.0f}",
                    ]
                )
            out["quarters"][q][name] = {
                **extra,
                "band": [round(b, 6) for b in band],
                "validationMdape": round(mdape(residuals), 3),
                "seconds": round(time.perf_counter() - started, 1),
            }
            print(f"{q} {name}: {out['quarters'][q][name]}", flush=True)
        with open(DIR / f"predictions-{q}.csv", "w", newline="", encoding="utf-8") as f:
            csv.writer(f).writerows(lines)
    (DIR / "python-info.json").write_text(json.dumps(out, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
