"""Train, select and export the imitation-learning navigation policy (Phase 10-3).

    analysis/.venv/Scripts/python ml/train_policy.py [--dataset data/ml/ml-v1]

Reads only the train and val splits of the dataset (never test / test_ood), verifies them
against the manifest, evaluates a non-learned greedy baseline, multinomial logistic regression
and a small MLP grid on val, and exports the chosen models in the robot-lab-policy@1 format
(src/ml/modelFormat.ts) plus parity fixtures. See ml/README.md.
"""

from __future__ import annotations

import os

# Fixed BLAS thread count before numpy loads: results must not depend on the machine default.
BLAS_THREADS = "4"
for _var in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ[_var] = BLAS_THREADS

import argparse
import copy
import hashlib
import json
import platform
import sys
import time
import warnings
from pathlib import Path

import numpy as np
import pandas as pd
import scipy
import sklearn
from sklearn.exceptions import ConvergenceWarning
from sklearn.linear_model import LogisticRegression
from sklearn.neural_network import MLPClassifier

# ---------------------------------------------------------------------------------------------
# Contract (must match src/ml/schema.ts and src/ml/modelFormat.ts).

MODEL_FORMAT = "robot-lab-policy@1"
FEATURE_VERSION = "local-window-11@1"
ML_SCHEMA_VERSION = "1.0.0"
WINDOW_SIZE = 11
WINDOW_RADIUS = (WINDOW_SIZE - 1) // 2
WINDOW_CELLS = WINDOW_SIZE * WINDOW_SIZE
GOAL_FEATURES = 6
FEATURE_LENGTH = WINDOW_CELLS + GOAL_FEATURES
GOAL_DISTANCE_CLIP = 32
ACTIONS = [("E", 1, 0), ("SE", 1, 1), ("S", 0, 1), ("SW", -1, 1), ("W", -1, 0), ("NW", -1, -1), ("N", 0, -1), ("NE", 1, -1)]
ACTION_NAMES = [a[0] for a in ACTIONS]
N_ACTIONS = len(ACTIONS)
GOAL_UX, GOAL_UY, GOAL_DIST, GOAL_DX, GOAL_DY, GOAL_IN_WINDOW = range(GOAL_FEATURES)
CENTRE_INDEX = WINDOW_RADIUS * WINDOW_SIZE + WINDOW_RADIUS
SQRT2 = np.sqrt(2.0)

# Only these splits may ever be opened here (test / test_ood are evaluated later, once).
ALLOWED_SPLITS = ("train", "val")
DATA_FILES = ("samples.csv", "windows.u8", "goal.f32")

# ---------------------------------------------------------------------------------------------
# Training configuration.

SEED = 20261125
LOGREG_C_GRID = (0.1, 1.0, 10.0)
LOGREG_MAX_ITER = 2000
MLP_HIDDEN_GRID = ((64,), (128, 64), (256, 128))
MLP_ALPHA_GRID = (1e-4, 1e-3)
MLP_BATCH_SIZE = 256
MLP_LEARNING_RATE = 1e-3
MLP_MAX_EPOCHS = 30
# Stop a config after this many epochs without a new best val score (best epoch is kept).
MLP_PATIENCE = 6
PARITY_SAMPLES = 64
QUICK_TRAIN_ROWS = 20_000
TIMING_WARMUP = 200
TIMING_SAMPLES = 2000
# Ties in the greedy score are resolved in ACTIONS order; this absorbs float rounding.
GREEDY_TIE_EPS = 1e-9
SELECTION_METRIC = "optimal_accuracy_masked"
# Simpler first: used to break selection ties.
COMPLEXITY_ORDER = {"greedy": 0, "logistic_regression": 1, "mlp": 2}

REPO_ROOT = Path(__file__).resolve().parent.parent


def log(message: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {message}", flush=True)


# ---------------------------------------------------------------------------------------------
# Data loading and verification.


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_manifest(dataset: Path) -> tuple[dict, str]:
    path = dataset / "manifest.json"
    manifest = json.loads(path.read_text(encoding="utf-8"))
    checks = {
        "feature_version": FEATURE_VERSION,
        "ml_schema_version": ML_SCHEMA_VERSION,
        "window_size": WINDOW_SIZE,
        "window_cells": WINDOW_CELLS,
        "goal_features": GOAL_FEATURES,
        "goal_distance_clip": GOAL_DISTANCE_CLIP,
        "actions": ACTION_NAMES,
    }
    for key, expected in checks.items():
        if manifest.get(key) != expected:
            raise SystemExit(f"manifest {key} = {manifest.get(key)!r}, expected {expected!r}")
    return manifest, sha256_file(path)


def verify_split_files(dataset: Path, manifest: dict, split: str) -> None:
    if split not in ALLOWED_SPLITS:
        raise SystemExit(f"refusing to open split {split!r}")
    for name in DATA_FILES:
        path = dataset / split / name
        expected = manifest["files"][split][name]
        size = path.stat().st_size
        if size != expected["bytes"]:
            raise SystemExit(f"{path}: {size} bytes, manifest says {expected['bytes']}")
        digest = sha256_file(path)
        if digest != expected["sha256"]:
            raise SystemExit(f"{path}: sha256 {digest} does not match the manifest")


def window_action_mask(windows: np.ndarray) -> np.ndarray:
    """windowActionMask() from src/ml/features.ts, vectorised."""

    def free(d_col: int, d_row: int) -> np.ndarray:
        return windows[:, CENTRE_INDEX + d_row * WINDOW_SIZE + d_col] != 1

    mask = np.zeros(len(windows), dtype=np.int64)
    for a, (_, d_col, d_row) in enumerate(ACTIONS):
        ok = free(d_col, d_row)
        if d_col != 0 and d_row != 0:
            ok &= free(d_col, 0) & free(0, d_row)
        mask |= ok.astype(np.int64) << a
    return mask


def load_split(dataset: Path, manifest: dict, split: str) -> dict:
    verify_split_files(dataset, manifest, split)
    folder = dataset / split
    samples = pd.read_csv(folder / "samples.csv")
    windows = np.fromfile(folder / "windows.u8", dtype=np.uint8).reshape(-1, WINDOW_CELLS)
    goal = np.fromfile(folder / "goal.f32", dtype="<f4").reshape(-1, GOAL_FEATURES)
    n = manifest["counts"][split]["samples"]
    if not (len(samples) == len(windows) == len(goal) == n):
        raise SystemExit(f"{split}: row counts {len(samples)}/{len(windows)}/{len(goal)} != manifest {n}")
    if (samples["split"] != split).any():
        raise SystemExit(f"{split}: samples.csv contains rows of another split")
    if not np.isin(windows, (0, 1)).all() or (windows[:, CENTRE_INDEX] != 0).any():
        raise SystemExit(f"{split}: window bytes must be 0/1 with a free centre")
    # The valid mask is a function of the window alone; a mismatch means the bytes are misread.
    if not np.array_equal(window_action_mask(windows), samples["valid_mask"].to_numpy()):
        raise SystemExit(f"{split}: valid_mask does not match the window bytes")
    labels = samples["expert_action"].to_numpy()
    valid = bits(samples["valid_mask"].to_numpy())
    optimal = bits(samples["optimal_mask"].to_numpy())
    if not optimal[np.arange(n), labels].all() or not valid[np.arange(n), labels].all():
        raise SystemExit(f"{split}: expert_action must lie in optimal_mask and valid_mask")
    # Features in schema order: window bytes as 0/1, then the goal floats (float32 values held exactly).
    features = np.hstack([windows.astype(np.float64), goal.astype(np.float64)])
    return {"samples": samples, "X": features, "y": labels, "valid": valid, "optimal": optimal, "n": n}


def bits(masks: np.ndarray) -> np.ndarray:
    return ((masks[:, None] >> np.arange(N_ACTIONS)) & 1).astype(bool)


# ---------------------------------------------------------------------------------------------
# Greedy baseline (non-learned, same local observation).


def octile(d_col: np.ndarray, d_row: np.ndarray) -> np.ndarray:
    dx, dy = np.abs(d_col), np.abs(d_row)
    return dx + dy + (SQRT2 - 2.0) * np.minimum(dx, dy)


def reconstruct_goal(goal: np.ndarray) -> np.ndarray:
    """Relative goal (dCol, dRow) recovered from the 6 goal features.

    - inWindow = 1: dx·R, dy·R are the exact deltas (no clamping inside the window).
    - otherwise, dist < 1: the unit vector fixes the direction exactly and the octile distance
      dist·CLIP fixes the length (octile is 1-homogeneous): delta = D / octile(u) · u.
    - otherwise (dist = 1, goal ≥ CLIP cells away): only the direction is known; the length is
      set to the lower bound CLIP. Greedy choices toward a far goal depend almost only on the
      direction, but this case is an approximation.
    Results are real-valued (float32 feature rounding), not snapped to integer cells.
    """
    ux, uy, dist = goal[:, GOAL_UX], goal[:, GOAL_UY], goal[:, GOAL_DIST]
    in_window = goal[:, GOAL_IN_WINDOW] == 1
    unit_octile = octile(ux, uy)
    length = np.where(unit_octile > 0, np.minimum(dist, 1.0) * GOAL_DISTANCE_CLIP / np.where(unit_octile > 0, unit_octile, 1), 0)
    d_col = np.where(in_window, goal[:, GOAL_DX] * WINDOW_RADIUS, length * ux)
    d_row = np.where(in_window, goal[:, GOAL_DY] * WINDOW_RADIUS, length * uy)
    return np.stack([d_col, d_row], axis=1)


def greedy_scores(goal: np.ndarray) -> np.ndarray:
    """Negated octile distance to the reconstructed goal after each action (higher = better)."""
    delta = reconstruct_goal(goal)
    scores = np.empty((len(goal), N_ACTIONS))
    for a, (_, d_col, d_row) in enumerate(ACTIONS):
        scores[:, a] = -octile(delta[:, 0] - d_col, delta[:, 1] - d_row)
    return scores


def argmax_first(scores: np.ndarray, allowed: np.ndarray | None, eps: float = 0.0) -> np.ndarray:
    """Index of the best score (restricted to `allowed`); ties within eps go to the lowest index."""
    s = scores if allowed is None else np.where(allowed, scores, -np.inf)
    best = s.max(axis=1, keepdims=True)
    return np.argmax(s >= best - eps, axis=1)


# ---------------------------------------------------------------------------------------------
# Metrics.

METRIC_COLUMNS = ["n", "expert_accuracy", "optimal_accuracy", "balanced_accuracy", "invalid_top1_rate"] + [
    f"recall_{name}" for name in ACTION_NAMES
]


def step_metrics(pred: np.ndarray, data: dict, rows: np.ndarray) -> dict:
    y, p = data["y"][rows], pred[rows]
    idx = np.arange(len(rows))
    recalls = [float((p[y == a] == a).mean()) if (y == a).any() else float("nan") for a in range(N_ACTIONS)]
    present = [r for r in recalls if not np.isnan(r)]
    result = {
        "n": int(len(rows)),
        "expert_accuracy": float((p == y).mean()),
        "optimal_accuracy": float(data["optimal"][rows][idx, p].mean()),
        "balanced_accuracy": float(np.mean(present)),
        "invalid_top1_rate": float((~data["valid"][rows][idx, p]).mean()),
    }
    result.update({f"recall_{name}": r for name, r in zip(ACTION_NAMES, recalls)})
    return result


def evaluate_candidate(name: str, scores: np.ndarray, data: dict, tie_eps: float = 0.0) -> list[dict]:
    """Rows of the val metrics table: masked and unmasked argmax, overall and per group."""
    samples = data["samples"]
    predictions = {
        "masked": argmax_first(scores, data["valid"], tie_eps),
        "unmasked": argmax_first(scores, None, tie_eps),
    }
    groups = [("all", "all", np.arange(data["n"]))]
    for column in ("grid_size", "obstacle_density"):
        for value in sorted(samples[column].unique()):
            groups.append((column, str(value), np.flatnonzero(samples[column].to_numpy() == value)))
    rows = []
    for mode, pred in predictions.items():
        for column, value, idx in groups:
            rows.append({"candidate": name, "mode": mode, "group": column, "value": value, **step_metrics(pred, data, idx)})
    return rows


def overall(rows: list[dict], mode: str) -> dict:
    return next(r for r in rows if r["mode"] == mode and r["group"] == "all")


def flat_val_metrics(rows: list[dict]) -> dict:
    """metrics.val for the model JSON: overall masked/unmasked metrics plus key per-group scores."""
    out: dict[str, float] = {"n": overall(rows, "masked")["n"]}
    for mode in ("masked", "unmasked"):
        r = overall(rows, mode)
        for key in METRIC_COLUMNS[1:]:
            out[f"{key}_{mode}"] = r[key]
    for r in rows:
        if r["mode"] == "masked" and r["group"] != "all":
            for key in ("expert_accuracy", "optimal_accuracy"):
                out[f"{key}_masked@{r['group']}={r['value']}"] = r[key]
    return out


# ---------------------------------------------------------------------------------------------
# Models: scaler, float32-precision export, forward pass.


def f32_number(x: float) -> float:
    """Shortest decimal that round-trips to the same float32, as a float64.

    Keeps the JSON compact (≈9 significant digits instead of 17). The exported value (not the
    in-memory float32) is what every metric and parity probability below is computed from.
    """
    value = float(str(np.float32(x)))
    assert np.float32(value) == np.float32(x)
    return value


def f32_array(a: np.ndarray) -> np.ndarray:
    flat = np.asarray(a, dtype=np.float32).ravel()
    return np.array([f32_number(v) for v in flat], dtype=np.float64).reshape(np.shape(a))


def fit_scaler(X: np.ndarray) -> dict:
    mean = X.mean(axis=0)
    std = X.std(axis=0)
    # Constant columns (the robot's own cell is always free) keep scale 1, as StandardScaler does.
    scale = np.where(std > 0, std, 1.0)
    scaler = {"mean": f32_array(mean), "scale": f32_array(scale)}
    assert (scaler["scale"] != 0).all()
    return scaler


def apply_scaler(X: np.ndarray, scaler: dict) -> np.ndarray:
    return (X - scaler["mean"]) / scaler["scale"]


def layers_from_sklearn(model) -> list[dict]:
    if isinstance(model, LogisticRegression):
        return [{"weights": f32_array(model.coef_), "bias": f32_array(model.intercept_), "activation": "identity"}]
    layers = []
    for i, (w, b) in enumerate(zip(model.coefs_, model.intercepts_)):
        last = i == len(model.coefs_) - 1
        layers.append({"weights": f32_array(w.T), "bias": f32_array(b), "activation": "identity" if last else "relu"})
    return layers


def install_exported_weights(model, layers: list[dict]) -> None:
    """Make the sklearn model use exactly the exported (float32-precision) float64 weights."""
    if isinstance(model, LogisticRegression):
        model.coef_ = layers[0]["weights"].copy()
        model.intercept_ = layers[0]["bias"].copy()
    else:
        model.coefs_ = [layer["weights"].T.copy() for layer in layers]
        model.intercepts_ = [layer["bias"].copy() for layer in layers]


def forward_logits(X: np.ndarray, scaler: dict | None, layers: list[dict]) -> np.ndarray:
    """The robot-lab-policy@1 forward pass (modelFormat.ts) up to the logits."""
    x = apply_scaler(X, scaler) if scaler is not None else X
    for layer in layers:
        x = x @ np.asarray(layer["weights"]).T + np.asarray(layer["bias"])
        if layer["activation"] == "relu":
            x = np.maximum(x, 0)
    return x


def softmax(logits: np.ndarray) -> np.ndarray:
    z = logits - logits.max(axis=1, keepdims=True)
    e = np.exp(z)
    return e / e.sum(axis=1, keepdims=True)


def time_forward(X: np.ndarray, valid: np.ndarray, scaler: dict, layers: list[dict]) -> dict:
    """Per-sample numpy forward pass + masked argmax (informational; this machine, this process)."""
    weights = [(np.asarray(l["weights"]), np.asarray(l["bias"]), l["activation"] == "relu") for l in layers]
    mean, scale = scaler["mean"], scaler["scale"]

    def step(x: np.ndarray, allowed: np.ndarray) -> int:
        h = (x - mean) / scale
        for w, b, relu in weights:
            h = w @ h + b
            if relu:
                h = np.maximum(h, 0)
        return int(np.argmax(np.where(allowed, h, -np.inf)))

    order = np.arange(TIMING_WARMUP + TIMING_SAMPLES) % len(X)
    for i in order[:TIMING_WARMUP]:
        step(X[i], valid[i])
    times = []
    for i in order[TIMING_WARMUP:]:
        start = time.perf_counter_ns()
        step(X[i], valid[i])
        times.append(time.perf_counter_ns() - start)
    t = np.array(times) / 1000.0
    return {"inference_us_median": float(np.median(t)), "inference_us_p95": float(np.percentile(t, 95)), "inference_samples": len(t)}


def balanced_sample_weight(y: np.ndarray) -> np.ndarray:
    counts = np.bincount(y, minlength=N_ACTIONS)
    return (len(y) / (N_ACTIONS * counts))[y]


# ---------------------------------------------------------------------------------------------
# Training.


def train_logistic(Xs: np.ndarray, y: np.ndarray, C: float, weighted: bool) -> tuple[LogisticRegression, float]:
    model = LogisticRegression(C=C, max_iter=LOGREG_MAX_ITER, solver="lbfgs", random_state=SEED)
    start = time.perf_counter()
    with warnings.catch_warnings():
        # Convergence is recorded (n_iter < max_iter) instead of printed.
        warnings.simplefilter("ignore", ConvergenceWarning)
        model.fit(Xs, y, sample_weight=balanced_sample_weight(y) if weighted else None)
    return model, time.perf_counter() - start


def masked_optimal_accuracy(scores: np.ndarray, data: dict) -> float:
    pred = argmax_first(scores, data["valid"])
    return float(data["optimal"][np.arange(data["n"]), pred].mean())


def train_mlp(Xs32: np.ndarray, y: np.ndarray, Xv32: np.ndarray, val: dict, hidden: tuple, alpha: float, weighted: bool):
    """Epoch-wise adam via partial_fit; keep the epoch with the best val masked optimal accuracy.

    Rows are shuffled by our own seeded generator each epoch (sklearn re-seeds its shuffle on every
    partial_fit call, which would repeat one permutation). No sklearn early_stopping: its random
    row hold-out would put symmetric copies of a state on both sides.
    """
    model = MLPClassifier(
        hidden_layer_sizes=hidden,
        activation="relu",
        solver="adam",
        alpha=alpha,
        batch_size=MLP_BATCH_SIZE,
        learning_rate_init=MLP_LEARNING_RATE,
        shuffle=False,
        random_state=SEED,
    )
    rng = np.random.default_rng(SEED)
    weights = balanced_sample_weight(y) if weighted else None
    best_score, best_epoch, best_model, history = -1.0, 0, None, []
    start = time.perf_counter()
    for epoch in range(1, MLP_MAX_EPOCHS + 1):
        perm = rng.permutation(len(y))
        model.partial_fit(Xs32[perm], y[perm], classes=np.arange(N_ACTIONS), sample_weight=None if weights is None else weights[perm])
        score = masked_optimal_accuracy(model.predict_proba(Xv32), val)
        history.append({"epoch": epoch, "train_loss": float(model.loss_), "val_optimal_accuracy_masked": score})
        if score > best_score:
            best_score, best_epoch, best_model = score, epoch, copy.deepcopy(model)
        elif epoch - best_epoch >= MLP_PATIENCE:
            break
    elapsed = time.perf_counter() - start
    return best_model, best_epoch, history, elapsed


# ---------------------------------------------------------------------------------------------
# Main.


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--dataset", default="data/ml/ml-v1")
    parser.add_argument("--models-dir", default="models")
    parser.add_argument("--reports-dir", default="ml/reports")
    parser.add_argument("--quick", action="store_true", help="smoke test only: tiny grid, 2 epochs, 20k train rows")
    args = parser.parse_args()
    global LOGREG_C_GRID, MLP_HIDDEN_GRID, MLP_ALPHA_GRID, MLP_MAX_EPOCHS
    if args.quick:
        LOGREG_C_GRID, MLP_HIDDEN_GRID, MLP_ALPHA_GRID, MLP_MAX_EPOCHS = (1.0,), ((64,),), (1e-4,), 2
    run_start = time.perf_counter()

    dataset = (REPO_ROOT / args.dataset).resolve()
    models_dir = (REPO_ROOT / args.models_dir).resolve()
    reports_dir = (REPO_ROOT / args.reports_dir).resolve()
    models_dir.mkdir(parents=True, exist_ok=True)
    reports_dir.mkdir(parents=True, exist_ok=True)

    manifest, manifest_sha = load_manifest(dataset)
    log(f"dataset {manifest['dataset_id']} manifest sha256 {manifest_sha}")
    t0 = time.perf_counter()
    train = load_split(dataset, manifest, "train")
    val = load_split(dataset, manifest, "val")
    load_seconds = time.perf_counter() - t0
    log(f"loaded + verified train {train['n']} / val {val['n']} samples in {load_seconds:.1f}s")

    if args.quick:
        keep = np.arange(0, train["n"], max(1, train["n"] // QUICK_TRAIN_ROWS))
        train = {k: (v.iloc[keep].reset_index(drop=True) if k == "samples" else v[keep]) if k != "n" else len(keep) for k, v in train.items()}
    scaler = fit_scaler(train["X"])
    Xs32 = apply_scaler(train["X"], scaler).astype(np.float32)
    Xv = apply_scaler(val["X"], scaler)
    Xv32 = Xv.astype(np.float32)
    y = train["y"]

    candidates = []  # dicts: name, family, rows, plus model info for learned ones
    rows_all: list[dict] = []

    # Greedy baseline, plus how well its goal reconstruction matches the true delta (val is not
    # augmented, so the true delta is goal - cell from samples.csv; diagnostic only).
    if (val["samples"]["symmetry"] != 0).any():
        raise SystemExit("val is expected to be unaugmented")
    goal_val = val["X"][:, WINDOW_CELLS:]
    est = reconstruct_goal(goal_val)
    true_delta = np.stack([(val["samples"][a] - val["samples"][b]).to_numpy() for a, b in (("goal_col", "col"), ("goal_row", "row"))], axis=1)
    err = np.abs(est - true_delta).max(axis=1)
    in_window = goal_val[:, GOAL_IN_WINDOW] == 1
    far = ~in_window & (goal_val[:, GOAL_DIST] >= 1)
    greedy_diag = {}
    for case, sel in (("in_window", in_window), ("outside_window_dist_lt_clip", ~in_window & ~far), ("dist_ge_clip", far)):
        greedy_diag[case] = {"n": int(sel.sum()), "max_abs_error_cells": float(err[sel].max()) if sel.any() else None,
                             "median_abs_error_cells": float(np.median(err[sel])) if sel.any() else None}
    log(f"greedy goal reconstruction: {greedy_diag}")
    g_rows = evaluate_candidate("greedy", greedy_scores(goal_val), val, GREEDY_TIE_EPS)
    candidates.append({"name": "greedy", "family": "greedy", "rows": g_rows, "params": {}})
    rows_all += g_rows
    log(f"greedy: masked optimal acc {overall(g_rows, 'masked')['optimal_accuracy']:.4f}")

    def add_learned(name: str, family: str, model, params: dict, seconds: float, extra: dict) -> dict:
        layers = layers_from_sklearn(model)
        install_exported_weights(model, layers)
        scores = forward_logits(val["X"], scaler, layers)
        rows = evaluate_candidate(name, scores, val)
        cand = {"name": name, "family": family, "rows": rows, "params": params, "model": model, "layers": layers,
                "train_seconds": seconds, **extra}
        candidates.append(cand)
        rows_all.extend(rows)
        log(f"{name}: masked optimal acc {overall(rows, 'masked')['optimal_accuracy']:.4f} ({seconds:.1f}s)")
        return cand

    # Logistic regression: C grid unweighted, then the best C with balanced class weights.
    logreg = []
    for C in LOGREG_C_GRID:
        model, seconds = train_logistic(Xs32, y, C, weighted=False)
        logreg.append(add_learned(f"logreg_C{C:g}", "logistic_regression", model,
                                  {"C": C, "class_weight": None, "solver": "lbfgs", "max_iter": LOGREG_MAX_ITER},
                                  seconds, {"n_iter": int(model.n_iter_[0]), "converged": bool(model.n_iter_[0] < LOGREG_MAX_ITER)}))
    best_lr = max(logreg, key=lambda c: overall(c["rows"], "masked")["optimal_accuracy"])
    C = best_lr["params"]["C"]
    model, seconds = train_logistic(Xs32, y, C, weighted=True)
    logreg.append(add_learned(f"logreg_C{C:g}_balanced", "logistic_regression", model,
                              {"C": C, "class_weight": "balanced", "solver": "lbfgs", "max_iter": LOGREG_MAX_ITER},
                              seconds, {"n_iter": int(model.n_iter_[0]), "converged": bool(model.n_iter_[0] < LOGREG_MAX_ITER)}))

    # MLP grid (full train set), then the best config with balanced class weights.
    mlps = []

    def run_mlp(hidden: tuple, alpha: float, weighted: bool) -> dict:
        model, epoch, history, seconds = train_mlp(Xs32, y, Xv32, val, hidden, alpha, weighted)
        name = f"mlp_{'x'.join(map(str, hidden))}_a{alpha:g}" + ("_balanced" if weighted else "")
        params = {"hidden_layer_sizes": list(hidden), "activation": "relu", "solver": "adam", "alpha": alpha,
                  "batch_size": MLP_BATCH_SIZE, "learning_rate_init": MLP_LEARNING_RATE, "max_epochs": MLP_MAX_EPOCHS,
                  "patience": MLP_PATIENCE, "best_epoch": epoch, "class_weight": "balanced" if weighted else None}
        return add_learned(name, "mlp", model, params, seconds, {"history": history, "epochs_run": len(history)})

    for hidden in MLP_HIDDEN_GRID:
        for alpha in MLP_ALPHA_GRID:
            mlps.append(run_mlp(hidden, alpha, weighted=False))
    best_mlp = max(mlps, key=lambda c: overall(c["rows"], "masked")["optimal_accuracy"])
    mlps.append(run_mlp(tuple(best_mlp["params"]["hidden_layer_sizes"]), best_mlp["params"]["alpha"], weighted=True))

    # Selection: masked optimal-action accuracy on val; ties → simpler family, then fewer parameters.
    def n_params(c: dict) -> int:
        return sum(np.asarray(l["weights"]).size + np.asarray(l["bias"]).size for l in c.get("layers", []))

    def rank_key(c: dict):
        return (-overall(c["rows"], "masked")["optimal_accuracy"], COMPLEXITY_ORDER[c["family"]], n_params(c), c["name"])

    primary = min(candidates, key=rank_key)
    chosen_mlp = min(mlps, key=rank_key)
    chosen_lr = min(logreg, key=rank_key)
    log(f"primary: {primary['name']}; export mlp={chosen_mlp['name']} logreg={chosen_lr['name']}")

    # Inference timing (informational) for every learned candidate.
    for c in candidates:
        if "layers" in c:
            c["timing"] = time_forward(val["X"], val["valid"], scaler, c["layers"])

    # Exports.
    parity_idx = np.random.default_rng(SEED).choice(val["n"], size=PARITY_SAMPLES, replace=False)
    parity_idx.sort()
    exports = {}
    total_seconds_before_export = time.perf_counter() - run_start
    for model_id, cand in (("policy-mlp-v1", chosen_mlp), ("policy-logreg-v1", chosen_lr)):
        exports[model_id] = export_model(model_id, cand, scaler, val, parity_idx, models_dir, manifest, manifest_sha,
                                         train, load_seconds)

    # Reports.
    table = pd.DataFrame(rows_all, columns=["candidate", "mode", "group", "value"] + METRIC_COLUMNS)
    table.to_csv(reports_dir / "val_metrics.csv", index=False, float_format="%.6f", lineterminator="\n")
    summary = {
        "dataset_id": manifest["dataset_id"],
        "manifest_sha256": manifest_sha,
        "quick_smoke_test": args.quick,
        "splits_used": list(ALLOWED_SPLITS),
        "selection_metric": f"val {SELECTION_METRIC}",
        "primary_model": primary["name"],
        "greedy_goal_reconstruction": greedy_diag,
        "exports": exports,
        "environment": environment(),
        "seed": SEED,
        "wall_seconds": {"load_and_verify": load_seconds, "until_export": total_seconds_before_export,
                         "total": time.perf_counter() - run_start},
        "candidates": [
            {
                "name": c["name"],
                "family": c["family"],
                "params": c["params"],
                "n_parameters": n_params(c),
                "train_seconds": c.get("train_seconds"),
                "epochs_run": c.get("epochs_run"),
                "n_iter": c.get("n_iter"),
                "converged": c.get("converged"),
                "val_masked": overall(c["rows"], "masked"),
                "val_unmasked": overall(c["rows"], "unmasked"),
                "timing": c.get("timing"),
                "history": c.get("history"),
            }
            for c in candidates
        ],
    }
    (reports_dir / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8", newline="\n")
    log(f"done in {time.perf_counter() - run_start:.1f}s")


def display_path(path: Path) -> str:
    return os.path.relpath(path, REPO_ROOT).replace("\\", "/")


def environment() -> dict:
    return {
        "python": platform.python_version(),
        "numpy": np.__version__,
        "scipy": scipy.__version__,
        "pandas": pd.__version__,
        "sklearn": sklearn.__version__,
        "blas_threads": int(BLAS_THREADS),
        "os": f"{platform.system()} {platform.release()} {platform.machine()}",
    }


def export_model(model_id: str, cand: dict, scaler: dict, val: dict, parity_idx: np.ndarray, models_dir: Path,
                 manifest: dict, manifest_sha: str, train: dict, load_seconds: float) -> dict:
    layers = cand["layers"]
    model_json = {
        "format": MODEL_FORMAT,
        "model_id": model_id,
        "model_type": cand["family"],
        "feature_version": FEATURE_VERSION,
        "input_length": FEATURE_LENGTH,
        "actions": ACTION_NAMES,
        "scaler": {"mean": scaler["mean"].tolist(), "scale": scaler["scale"].tolist()},
        "layers": [{"weights": l["weights"].tolist(), "bias": l["bias"].tolist(), "activation": l["activation"]} for l in layers],
        "training": {
            "candidate": cand["name"],
            "dataset_id": manifest["dataset_id"],
            "manifest_sha256": manifest_sha,
            "label": "expert_action",
            "selection": f"val {SELECTION_METRIC}",
            "seed": SEED,
            "hyperparameters": cand["params"],
            "train_samples": int(train["n"]),
            "train_states": int((train["samples"]["symmetry"] == 0).sum()),
            "val_samples": int(val["n"]),
            "scaler": "standardize with train mean/std (std 0 -> 1)",
            "weights_precision": "float32 (shortest round-trip decimal)",
            "script": "ml/train_policy.py",
            "environment": environment(),
            "wall_times_s": {"load_and_verify": round(load_seconds, 3), "train": round(cand["train_seconds"], 3)},
        },
        "metrics": {"val": flat_val_metrics(cand["rows"])},
    }
    text = json.dumps(model_json, separators=(",", ":"), allow_nan=False) + "\n"
    path = models_dir / f"{model_id}.json"
    path.write_text(text, encoding="utf-8", newline="\n")

    # Parity: reload the JSON, run our numpy forward pass, compare with sklearn predict_proba.
    loaded = json.loads(path.read_text(encoding="utf-8"))
    j_scaler = {k: np.array(v) for k, v in loaded["scaler"].items()}
    j_layers = [{"weights": np.array(l["weights"]), "bias": np.array(l["bias"]), "activation": l["activation"]} for l in loaded["layers"]]
    inputs = val["X"][parity_idx]
    sk_proba = cand["model"].predict_proba(apply_scaler(inputs, j_scaler))
    np_proba = softmax(forward_logits(inputs, j_scaler, j_layers))
    max_diff = float(np.abs(sk_proba - np_proba).max())
    if max_diff > 1e-6:
        raise SystemExit(f"{model_id}: parity max abs diff {max_diff:g} > 1e-6")
    # Whole-val check too: the exported model reproduces the reported metrics.
    full_diff = float(np.abs(cand["model"].predict_proba(apply_scaler(val["X"], j_scaler)) - softmax(forward_logits(val["X"], j_scaler, j_layers))).max())
    parity = {"model_id": model_id, "inputs": inputs.tolist(), "probabilities": sk_proba.tolist()}
    parity_path = models_dir / f"{model_id}.parity.json"
    parity_path.write_text(json.dumps(parity, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")
    log(f"exported {path.name} ({path.stat().st_size} B), parity max diff {max_diff:.3g} (all val {full_diff:.3g})")
    return {
        "candidate": cand["name"],
        "path": display_path(path),
        "bytes": path.stat().st_size,
        "sha256": sha256_file(path),
        "parity_path": display_path(parity_path),
        "parity_bytes": parity_path.stat().st_size,
        "parity_samples": PARITY_SAMPLES,
        "parity_max_abs_diff": max_diff,
        "all_val_max_abs_diff": full_diff,
    }


if __name__ == "__main__":
    sys.exit(main())
