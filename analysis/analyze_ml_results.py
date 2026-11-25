"""Final imitation-learning policy evaluation: integrity checks and analysis (Phase 10-5).

Reads the single pre-registered final evaluation (docs/ML_DESIGN.md section 11) and writes every
number quoted in docs/ML_RESULTS.md:

    analysis/ml_results/results/*.csv          tidy tables
    analysis/ml_results/results/summary.json   headline numbers
    analysis/ml_results/figures/*.png          charts (6)

Inputs (read only):
    ml/eval/{val,test,test_ood}/episodes-*.csv, decision-times.csv, summary.json   (npm run ml:eval)
    data/ml/ml-v1/{val,test,test_ood}/{episodes.csv, samples.csv, windows.u8, goal.f32}, manifest.json
    models/policy-{mlp,logreg}-v1.json (+ .parity.json)   (robot-lab-policy@1)
    ml/reports/summary.json                                (training-time val step metrics)

Run from the repository root:

    analysis/.venv/Scripts/python analysis/analyze_ml_results.py

Nothing is re-trained or re-evaluated as episodes. The only new model computation is a numpy forward
pass of the frozen model JSON on the stored expert-path samples (step-level metrics on test /
test_ood, part of the single final evaluation). The script is deterministic (fixed bootstrap seed,
no timestamps in outputs) and exits non-zero if any integrity check fails.
"""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
from scipy.stats import binomtest  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "analysis" / "ml_results"
RESULTS_DIR = OUT_DIR / "results"
FIGURES_DIR = OUT_DIR / "figures"
DATA_DIR = ROOT / "data" / "ml" / "ml-v1"
EVAL_DIR = ROOT / "ml" / "eval"
MODELS_DIR = ROOT / "models"
TRAIN_SUMMARY = ROOT / "ml" / "reports" / "summary.json"

EVAL_SPLITS = ["val", "test", "test_ood"]
DATA_FILES = ["samples.csv", "windows.u8", "goal.f32", "episodes.csv"]
POLICIES = ["expert_astar", "greedy", "random_valid", "logreg", "mlp"]
# Deterministic, memoryless policies with the same local observation (loop rule applies).
LOCAL_DET = ["greedy", "logreg", "mlp"]
LEARNED = {"mlp": "policy-mlp-v1", "logreg": "policy-logreg-v1"}
POLICY_LABEL = {
    "expert_astar": "A* (full map)",
    "greedy": "greedy",
    "random_valid": "random valid",
    "logreg": "logistic",
    "mlp": "MLP",
}
# Fixed per policy in every chart. A* keeps the benchmark's A* blue.
POLICY_COLOR = {
    "expert_astar": "#2a78d6",
    "greedy": "#eb6834",
    "random_valid": "#898781",
    "logreg": "#eda100",
    "mlp": "#1baf7a",
}
POLICY_MARKER = {"expert_astar": "o", "greedy": "s", "random_valid": "x", "logreg": "D", "mlp": "^"}

# Report groups. test_ood holds two separate shifts; they are never pooled in a headline number.
GROUPS = ["val", "test", "ood_100", "ood_d40"]
GROUP_LABEL = {
    "val": "val (selection split)",
    "test": "test (in-distribution)",
    "ood_100": "test_ood 100x100 (10-30%)",
    "ood_d40": "test_ood 40% (20, 50)",
}
GROUP_SHORT = {"val": "val*", "test": "test", "ood_100": "OOD 100x100", "ood_d40": "OOD 40%"}
SPLIT_OF = {"val": "val", "test": "test", "ood_100": "test_ood", "ood_d40": "test_ood"}

# Mirrors src/ml/schema.ts and src/ml/evalSchema.ts.
WINDOW_SIZE = 11
WINDOW_CELLS = 121
CENTRE_INDEX = 60
GOAL_FEATURES = 6
GOAL_DISTANCE_CLIP = 32
WINDOW_RADIUS = 5
ACTION_NAMES = ["E", "SE", "S", "SW", "W", "NW", "N", "NE"]
ACTION_DELTAS = np.array([(1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1)])
GREEDY_TIE_EPS = 1e-9
END_REASONS = ["arrived", "loop", "step_limit", "no_valid_action", "not_attempted"]


def step_budget(optimal_steps):
    return 3 * optimal_steps + 10


# Tolerances. Costs are sums of 1 and sqrt(2); summary.json values are JS doubles of the same sums.
COST_TOL = 1e-9
SUMMARY_TOL = 1e-9
PARITY_TOL = 1e-6
Z_95 = 1.959963984540054
BOOTSTRAP_SEED = 20261125
BOOTSTRAP_RESAMPLES = 10000
TIMING_BOOTSTRAP_RESAMPLES = 2000
CI_LEVEL = 0.95
# optimal_steps bins (moves on the A* path).
STEP_BINS = [1, 11, 21, 41, 81, np.inf]
STEP_LABELS = ["1-10", "11-20", "21-40", "41-80", "81+"]

SURFACE = "#fcfcfb"
INK = "#0b0b0b"
INK_2 = "#52514e"
MUTED = "#898781"
GRID = "#e1e0d9"
AXIS = "#c3c2b7"


class CheckFailed(RuntimeError):
    pass


# --------------------------------------------------------------------------- utils


def r6(x):
    if isinstance(x, dict):
        return {str(k): r6(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [r6(v) for v in x]
    if isinstance(x, (float, np.floating)):
        return None if np.isnan(x) else float(f"{float(x):.6g}")
    if isinstance(x, np.integer):
        return int(x)
    if isinstance(x, np.bool_):
        return bool(x)
    return x


def write_csv(df: pd.DataFrame, name: str) -> None:
    df.to_csv(RESULTS_DIR / name, index=False, lineterminator="\n", float_format="%.10g")


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def read_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def wilson(k: int, n: int) -> tuple[float, float]:
    """Same formula as wilsonInterval in src/benchmark/aggregate.ts."""
    if n == 0:
        return (float("nan"), float("nan"))
    p = k / n
    z2 = Z_95 * Z_95
    d = 1 + z2 / n
    c = (p + z2 / (2 * n)) / d
    h = Z_95 * np.sqrt(p * (1 - p) / n + z2 / (4 * n * n)) / d
    return (max(0.0, c - h), min(1.0, c + h))


def q(x, p):
    """Type-7 quantile (numpy default = quantile() in src/benchmark/stats.ts)."""
    x = np.asarray(x, dtype=float)
    return float(np.quantile(x, p)) if len(x) else float("nan")


def spread(x) -> dict:
    x = np.asarray(x, dtype=float)
    if len(x) == 0:
        return {"n": 0, "median": None, "p90": None, "max": None}
    return {"n": int(len(x)), "median": q(x, 0.5), "p90": q(x, 0.9), "max": float(x.max())}


def dist_row(x, prefix: str = "") -> dict:
    x = np.asarray(x, dtype=float)
    out = {f"{prefix}n": int(len(x))}
    for name, p in [("p10", 0.1), ("p25", 0.25), ("median", 0.5), ("p75", 0.75), ("p90", 0.9)]:
        out[f"{prefix}{name}"] = q(x, p)
    out[f"{prefix}max"] = float(x.max()) if len(x) else float("nan")
    return out


def bits(masks: np.ndarray) -> np.ndarray:
    return ((np.asarray(masks, dtype=np.int64)[:, None] >> np.arange(8)) & 1).astype(bool)


def octile(dc, dr):
    dx, dy = np.abs(dc), np.abs(dr)
    return dx + dy + (np.sqrt(2.0) - 2.0) * np.minimum(dx, dy)


def argmax_first(scores: np.ndarray, allowed: np.ndarray | None, eps: float = 0.0) -> np.ndarray:
    """maskedArgmax in src/ml/policy.ts: best score among allowed, ties within eps -> lowest index."""
    s = scores if allowed is None else np.where(allowed, scores, -np.inf)
    best = s.max(axis=1, keepdims=True)
    return np.argmax(s >= best - eps, axis=1)


def window_action_mask(windows: np.ndarray) -> np.ndarray:
    def free(dc, dr):
        return windows[:, CENTRE_INDEX + dr * WINDOW_SIZE + dc] == 0

    mask = np.zeros(len(windows), dtype=np.int64)
    for a, (dc, dr) in enumerate(ACTION_DELTAS):
        ok = free(dc, dr)
        if dc != 0 and dr != 0:
            ok &= free(dc, 0) & free(0, dr)
        mask |= ok.astype(np.int64) << a
    return mask


def greedy_scores(goal: np.ndarray) -> np.ndarray:
    """greedy_scores() of ml/train_policy.py (= greedyScores in src/ml/policy.ts)."""
    ux, uy, dist = goal[:, 0], goal[:, 1], goal[:, 2]
    in_window = goal[:, 5] == 1
    unit_oct = octile(ux, uy)
    length = np.where(unit_oct > 0, np.minimum(dist, 1.0) * GOAL_DISTANCE_CLIP / np.where(unit_oct > 0, unit_oct, 1), 0)
    d_col = np.where(in_window, goal[:, 3] * WINDOW_RADIUS, length * ux)
    d_row = np.where(in_window, goal[:, 4] * WINDOW_RADIUS, length * uy)
    scores = np.empty((len(goal), 8))
    for a, (dc, dr) in enumerate(ACTION_DELTAS):
        scores[:, a] = -octile(d_col - dc, d_row - dr)
    return scores


def forward_logits(X: np.ndarray, model: dict) -> np.ndarray:
    """robot-lab-policy@1 forward pass (src/ml/modelFormat.ts) in float64, up to the logits."""
    x = X
    if model["scaler"] is not None:
        x = (x - np.asarray(model["scaler"]["mean"], dtype=float)) / np.asarray(model["scaler"]["scale"], dtype=float)
    for layer in model["layers"]:
        x = x @ np.asarray(layer["weights"], dtype=float).T + np.asarray(layer["bias"], dtype=float)
        if layer["activation"] == "relu":
            x = np.maximum(x, 0)
        elif layer["activation"] != "identity":
            raise CheckFailed(f"unknown activation {layer['activation']}")
    return x


def softmax(z: np.ndarray) -> np.ndarray:
    z = z - z.max(axis=1, keepdims=True)
    e = np.exp(z)
    return e / e.sum(axis=1, keepdims=True)


class Checks:
    def __init__(self):
        self.rows = []

    def __call__(self, name: str, ok: bool, n: int, detail: str = "") -> bool:
        self.rows.append({"check": name, "passed": bool(ok), "n_checked": int(n), "detail": detail})
        return bool(ok)

    def frame(self) -> pd.DataFrame:
        return pd.DataFrame(self.rows)


def close(a, b, tol=SUMMARY_TOL) -> bool:
    if a is None or b is None:
        return a is None and b is None
    if isinstance(a, float) and np.isnan(a):
        return b is None
    return abs(float(a) - float(b)) <= tol * max(1.0, abs(float(b)))


# --------------------------------------------------------------------------- loading


def load_eval(split: str) -> tuple[pd.DataFrame, pd.DataFrame, dict]:
    frames = []
    for p in POLICIES:
        df = pd.read_csv(EVAL_DIR / split / f"episodes-{p}.csv",
                         dtype={"map_id": str, "model_id": str, "reachable": str, "success": str, "end_reason": str},
                         keep_default_na=False, na_values=[""])
        for col in ("reachable", "success"):
            vals = df[col].astype(str)
            if not vals.isin(["true", "false"]).all():
                raise CheckFailed(f"{split}/{p}: column {col} is not true/false")
            df[col] = vals == "true"
        frames.append(df)
    ep = pd.concat(frames, ignore_index=True)
    times = pd.read_csv(EVAL_DIR / split / "decision-times.csv")
    summary = read_json(EVAL_DIR / split / "summary.json")
    return ep, times, summary


def load_samples(split: str, manifest: dict, chk: Checks):
    d = DATA_DIR / split
    for f in DATA_FILES:
        exp = manifest["files"][split][f]
        p = d / f
        ok = p.stat().st_size == exp["bytes"] and sha256(p) == exp["sha256"]
        chk(f"{split}/{f}: bytes and SHA-256 equal manifest.files", ok, 1)
        if not ok:
            raise CheckFailed(f"{split}/{f} differs from manifest.json")
    s = pd.read_csv(d / "samples.csv", dtype={"map_id": str})
    e = pd.read_csv(d / "episodes.csv", dtype={"map_id": str, "reachable": str}, keep_default_na=False, na_values=[""])
    e["reachable"] = e["reachable"].astype(str) == "true"
    w = np.fromfile(d / "windows.u8", dtype=np.uint8)
    g = np.fromfile(d / "goal.f32", dtype="<f4")
    n = len(s)
    ok = w.size == n * WINDOW_CELLS and g.size == n * GOAL_FEATURES
    chk(f"{split}: samples rows == windows bytes/121 == goal bytes/24", ok, n)
    if not ok:
        raise CheckFailed(f"{split}: binary sizes do not match samples.csv")
    w = w.reshape(n, WINDOW_CELLS)
    g = g.reshape(n, GOAL_FEATURES)
    chk(f"{split}: valid_mask == legal moves recomputed from window bytes (layout read correctly)",
        bool(np.array_equal(window_action_mask(w), s.valid_mask.to_numpy())), n)
    return s, e, w, g


def assign_group(df: pd.DataFrame) -> pd.Series:
    grp = df["split"].astype(object).copy()
    ood = df["split"] == "test_ood"
    grp[ood & (df["grid_size"] == 100)] = "ood_100"
    grp[ood & (df["obstacle_density"] == 0.4)] = "ood_d40"
    return grp


# --------------------------------------------------------------------------- integrity: episodes


def check_episodes(chk: Checks, split: str, ep: pd.DataFrame, data_ep: pd.DataFrame, samples: pd.DataFrame) -> None:
    n_data = len(data_ep)
    chk(f"{split}: data episodes.csv has no failed maps and unique map_seed",
        bool((data_ep.generation_status == "ok").all() and data_ep.map_seed.is_unique), n_data)
    ref = data_ep.set_index("map_seed")
    for p in POLICIES:
        df = ep[ep.policy == p]
        same_set = len(df) == n_data and df.map_seed.is_unique and set(df.map_seed) == set(ref.index)
        chk(f"{split}/{p}: one row per episode of data episodes.csv ({n_data})", same_set, len(df))
        if not same_set:
            raise CheckFailed(f"{split}/{p}: episode set differs from the dataset")
        r = ref.loc[df.map_seed]
        chk(f"{split}/{p}: map_id, grid_size, density, reachable equal data episodes.csv",
            bool((df.map_id.to_numpy() == r.map_id.to_numpy()).all()
                 and (df.grid_size.to_numpy() == r.grid_size.to_numpy()).all()
                 and np.allclose(df.obstacle_density.to_numpy(), r.obstacle_density.to_numpy())
                 and (df.reachable.to_numpy() == r.reachable.to_numpy()).all()), len(df))
        reach = df.reachable.to_numpy()
        oc_ok = np.allclose(df.optimal_cost.to_numpy()[reach], r.optimal_cost.to_numpy()[reach], rtol=0, atol=COST_TOL) \
            and df.optimal_cost[~reach].isna().all()
        os_ok = (df.optimal_steps.to_numpy()[reach] == r.path_cells.to_numpy()[reach] - 1).all() \
            and df.optimal_steps[~reach].isna().all()
        chk(f"{split}/{p}: optimal_cost and optimal_steps (= path_cells - 1) equal data episodes.csv",
            bool(oc_ok and os_ok), len(df))
        chk(f"{split}/{p}: split column and policy column constant",
            bool((df.split == split).all()), len(df))
        chk(f"{split}/{p}: model_id is {LEARNED.get(p)} ",
            bool((df.model_id == LEARNED[p]).all()) if p in LEARNED else bool(df.model_id.isna().all()), len(df))
        chk(f"{split}/{p}: success <=> end_reason == arrived",
            bool((df.success == (df.end_reason == "arrived")).all()), len(df))
        chk(f"{split}/{p}: end_reason in contract set", bool(df.end_reason.isin(END_REASONS).all()), len(df))
        chk(f"{split}/{p}: no success on an unreachable goal", bool(not (df.success & ~df.reachable).any()), len(df))
        s = df[df.success]
        chk(f"{split}/{p}: cost_ratio >= 1 on success and = path_cost / optimal_cost",
            bool((s.cost_ratio >= 1 - COST_TOL).all()
                 and np.allclose(s.cost_ratio, s.path_cost / s.optimal_cost, rtol=1e-12, atol=0)), len(s))
        chk(f"{split}/{p}: cost_ratio, driven_distance_m null exactly when not success",
            bool(df.cost_ratio.isna().eq(~df.success).all() and df.driven_distance_m.isna().eq(~df.success).all()), len(df))
        chk(f"{split}/{p}: expert_driven_distance_m present exactly on reachable episodes",
            bool(df.expert_driven_distance_m.notna().eq(df.reachable).all()), len(df))
        chk(f"{split}/{p}: 0 <= optimal_moves <= steps; first_suboptimal_step null <=> optimal_moves == steps",
            bool((df.optimal_moves >= 0).all() and (df.optimal_moves <= df.steps).all()
                 and df.first_suboptimal_step.isna().eq(df.optimal_moves == df.steps).all()
                 and (df.first_suboptimal_step.dropna() < df.steps[df.first_suboptimal_step.notna()]).all()), len(df))
        # Path cost is a sum of 1 and sqrt(2) over `steps` moves.
        chk(f"{split}/{p}: steps <= path_cost <= steps*sqrt(2)",
            bool(((df.path_cost >= df.steps - COST_TOL) & (df.path_cost <= df.steps * np.sqrt(2) + COST_TOL)).all()), len(df))
        rr = df[df.reachable]
        budget_ok = (rr.steps <= step_budget(rr.optimal_steps) + 1).all()
        sl = rr[rr.end_reason == "step_limit"]
        chk(f"{split}/{p}: reachable steps <= stepBudget+1, step_limit rows have steps == budget+1",
            bool(budget_ok and (sl.steps == step_budget(sl.optimal_steps) + 1).all()), len(rr))
        if p in LOCAL_DET:
            # All-optimal moves strictly decrease cost-to-go, so a failure needs a suboptimal move.
            f = rr[~rr.success]
            chk(f"{split}/{p}: every reachable failure contains a suboptimal move", bool(f.first_suboptimal_step.notna().all()), len(f))
    ex = ep[ep.policy == "expert_astar"]
    chk(f"{split}/expert_astar: every reachable episode arrives with steps = optimal_steps, cost_ratio = 1, driven ratio = 1",
        bool((ex[ex.reachable].end_reason == "arrived").all()
             and (ex[ex.reachable].steps == ex[ex.reachable].optimal_steps).all()
             and np.allclose(ex[ex.reachable].cost_ratio, 1, rtol=0, atol=COST_TOL)
             and np.allclose(ex[ex.reachable].driven_distance_m, ex[ex.reachable].expert_driven_distance_m, rtol=0, atol=1e-12)),
        int(ex.reachable.sum()))
    chk(f"{split}/expert_astar: every unreachable episode is not_attempted",
        bool((ex[~ex.reachable].end_reason == "not_attempted").all()), int((~ex.reachable).sum()))
    chk(f"{split}: not_attempted only for expert on unreachable episodes",
        bool(not ((ep.end_reason == "not_attempted") & (ep.policy != "expert_astar")).any()), len(ep))
    # expert_driven_distance_m is per episode, identical across policies.
    piv = ep[ep.reachable].pivot(index="map_seed", columns="policy", values="expert_driven_distance_m")
    chk(f"{split}: expert_driven_distance_m identical across policies per episode",
        bool((piv.nunique(axis=1) == 1).all()), len(piv))
    # Stored samples belong to the same episodes: states per episode = optimal_steps.
    cnt = samples.groupby("map_seed").size()
    ex_r = ex[ex.reachable].set_index("map_seed")
    chk(f"{split}: samples per reachable episode == optimal_steps, none for unreachable",
        bool(set(cnt.index) == set(ex_r.index) and (cnt.loc[ex_r.index].to_numpy() == ex_r.optimal_steps.to_numpy()).all()),
        len(cnt))


def check_files_and_models(chk: Checks, split: str, summary: dict) -> None:
    for name, info in summary["files"].items():
        p = EVAL_DIR / split / name
        chk(f"{split}/{name}: bytes and SHA-256 equal summary.json files", p.stat().st_size == info["bytes"]
            and sha256(p) == info["sha256"], info["rows"])
    for key, info in summary["models"].items():
        p = ROOT / info["file"]
        chk(f"{split}: {info['file']} SHA-256 equals the hash recorded at evaluation", sha256(p) == info["sha256"], 1)


def check_times(chk: Checks, split: str, ep: pd.DataFrame, times: pd.DataFrame) -> None:
    for p in POLICIES:
        df = ep[ep.policy == p].set_index("map_seed")
        t = times[times.policy == p]
        if p == "expert_astar":
            chk(f"{split}/expert_astar: not timed", len(t) == 0 and df.decision_ms_median.isna().all(), len(df))
            continue
        cnt = t.groupby("map_seed").size().reindex(df.index, fill_value=0)
        # One timed decision per move (no_valid_action ends before a decision).
        chk(f"{split}/{p}: decisions per episode == steps", bool((cnt == df.steps).all()), len(df))
        g = t.groupby("map_seed").ms
        med = g.quantile(0.5).reindex(df.index)
        p95 = g.quantile(0.95).reindex(df.index)
        ok = np.allclose(med.dropna(), df.decision_ms_median[med.notna()], rtol=1e-12, atol=1e-15) and \
            np.allclose(p95.dropna(), df.decision_ms_p95[p95.notna()], rtol=1e-12, atol=1e-15) and \
            df.decision_ms_median[med.isna()].isna().all()
        chk(f"{split}/{p}: per-episode decision_ms_median/p95 reproduce from decision-times.csv", bool(ok), len(df))


def recompute_group(df: pd.DataFrame, t: pd.DataFrame, acc) -> dict:
    """summarizeGroup() + independenceReference() of src/ml/evaluation.ts in pandas."""
    reach = df[df.reachable]
    succ = reach[reach.success]
    k, n = len(succ), len(reach)
    lo, hi = wilson(k, n)
    om, st = int(reach.optimal_moves.sum()), int(reach.steps.sum())
    ws = reach[reach.first_suboptimal_step.notna()]
    out = {
        "episodes": len(df), "reachable": n, "unreachable": len(df) - n,
        "success": {"k": k, "n": n, "rate": None if n == 0 else k / n,
                    "wilson_low": None if n == 0 else lo, "wilson_high": None if n == 0 else hi},
        "outcomes_reachable": {r: int((reach.end_reason == r).sum()) for r in END_REASONS},
        "outcomes_unreachable": {r: int((df[~df.reachable].end_reason == r).sum()) for r in END_REASONS},
        "cost_ratio": spread(succ.cost_ratio),
        "driven_distance_ratio": spread(succ.driven_distance_m / succ.expert_driven_distance_m),
        "on_policy_optimal_rate": {"optimal_moves": om, "steps": st, "rate": None if st == 0 else om / st},
        "recovery": {"successes_with_suboptimal_move": int(succ.first_suboptimal_step.notna().sum()), "successes": k,
                     "share": None if k == 0 else succ.first_suboptimal_step.notna().sum() / k},
        "first_suboptimal_step": {**spread(ws.first_suboptimal_step), "reachable_without_suboptimal": n - len(ws),
                                  "at_step_0": int((ws.first_suboptimal_step == 0).sum())},
        "decision_ms": {"n": len(t), "median": q(t.ms, 0.5) if len(t) else None, "p95": q(t.ms, 0.95) if len(t) else None},
        "independence_reference_success": None if acc is None or n == 0 else float((acc ** reach.optimal_steps).mean()),
    }
    return out


def compare_nested(a, b, path: str, bad: list) -> None:
    if isinstance(b, dict):
        for key in b:
            if key not in a:
                bad.append(f"{path}.{key} missing")
            else:
                compare_nested(a[key], b[key], f"{path}.{key}", bad)
    elif not close(a, b):
        bad.append(f"{path}: {a} != {b}")


def check_summary(chk: Checks, split: str, ep: pd.DataFrame, times: pd.DataFrame, summary: dict) -> None:
    counts = summary["counts"]
    ex = ep[ep.policy == "expert_astar"]
    chk(f"{split}: summary.json counts == CSV counts",
        counts == {"episodes": len(ex), "reachable": int(ex.reachable.sum()), "unreachable": int((~ex.reachable).sum())}, len(ex))
    n_groups = 0
    bad: list[str] = []
    for p in POLICIES:
        pol = summary["policies"][p]
        acc = pol["expert_path_step_optimal_accuracy_val"]
        df_p = ep[ep.policy == p]
        t_p = times[times.policy == p]
        for key, ref in pol["groups"].items():
            sel = pd.Series(True, index=df_p.index)
            if key != "all":
                for part in key.split(","):
                    col, val = part.split("=")
                    sel &= np.isclose(df_p[col], float(val))
            g = df_p[sel]
            t = t_p[t_p.map_seed.isin(g.map_seed)]
            compare_nested(recompute_group(g, t, acc), ref, f"{p}.{key}", bad)
            n_groups += 1
    chk(f"{split}: every number in summary.json policies.*.groups reproduces from the CSVs", not bad, n_groups,
        "; ".join(bad[:5]))


# --------------------------------------------------------------------------- step level


def step_predictions(chk: Checks, models: dict, samples: dict, windows: dict, goals: dict) -> pd.DataFrame:
    """Masked argmax of greedy / logreg / mlp on every stored expert-path sample of val, test, test_ood."""
    rows = []
    for split in EVAL_SPLITS:
        s = samples[split]
        X = np.hstack([windows[split].astype(np.float64), goals[split].astype(np.float64)])
        valid = bits(s.valid_mask)
        optimal = bits(s.optimal_mask)
        y = s.expert_action.to_numpy()
        idx = np.arange(len(s))
        scores = {"greedy": (greedy_scores(goals[split].astype(np.float64)), GREEDY_TIE_EPS)}
        for p, m in models.items():
            scores[p] = (forward_logits(X, m), 0.0)
        for p, (sc, eps) in scores.items():
            pred = argmax_first(sc, valid, eps)
            pred_unmasked = argmax_first(sc, None, eps)
            rows.append(pd.DataFrame({
                "split": split, "policy": p, "map_seed": s.map_seed.to_numpy(), "step_index": s.step_index.to_numpy(),
                "grid_size": s.grid_size.to_numpy(), "obstacle_density": s.obstacle_density.to_numpy(),
                "expert_action": y, "pred": pred, "is_expert": pred == y, "is_optimal": optimal[idx, pred],
                "unmasked_invalid": ~valid[idx, pred_unmasked], "n_valid": valid.sum(1), "n_optimal": optimal.sum(1),
            }))
    return pd.concat(rows, ignore_index=True)


def check_step_level(chk: Checks, steps: pd.DataFrame, models: dict, eval_summaries: dict, parity: dict) -> None:
    for p, m in models.items():
        fx = parity[p]
        prob = softmax(forward_logits(np.asarray(fx["inputs"], dtype=float), m))
        diff = float(np.abs(prob - np.asarray(fx["probabilities"])).max())
        chk(f"{p}: numpy forward pass matches {LEARNED[p]}.parity.json (max |diff| {diff:.2e} <= {PARITY_TOL})",
            diff <= PARITY_TOL, len(fx["inputs"]))
    v = steps[steps.split == "val"]
    for p, m in models.items():
        ref = m["metrics"]["val"]
        d = v[v.policy == p]
        ok = d.is_optimal.mean() == ref["optimal_accuracy_masked"] and d.is_expert.mean() == ref["expert_accuracy_masked"]
        chk(f"{p}: val masked optimal/expert accuracy reproduce the model JSON metrics exactly", bool(ok), len(d),
            f"{d.is_optimal.mean()} vs {ref['optimal_accuracy_masked']}")
    for split in EVAL_SPLITS:
        for c in eval_summaries[split]["step_accuracy_self_check"]:
            d = v[v.policy == c["policy"]]
            chk(f"{split} summary self-check ({c['policy']}): val hits reproduce", int(d.is_optimal.sum()) == c["optimal_hits"]
                and int(d.is_expert.sum()) == c["expert_hits"], len(d))


def check_rollout_consistency(chk: Checks, steps: pd.DataFrame, ep_all: pd.DataFrame) -> pd.DataFrame:
    """Ties the numpy step predictions to the TS rollouts.

    Along the expert path the rollout sees exactly the stored observations until it first leaves the
    path. With j = first expert-path state where the prediction differs from the expert action:
      - no such j  -> the rollout follows the A* path: arrived, steps = optimal_steps, no suboptimal move;
      - pred[j] not optimal -> the first suboptimal move of the rollout is at step j.
    (pred[j] optimal but not the expert's -> the paths split; no constraint.)
    """
    rows = []
    for (split, p), d in steps.groupby(["split", "policy"], sort=False):
        d = d.sort_values(["map_seed", "step_index"])
        e = ep_all[(ep_all.split == split) & (ep_all.policy == p) & ep_all.reachable].set_index("map_seed")
        first_dev = d[~d.is_expert].groupby("map_seed").first()
        follows = e.index.difference(first_dev.index)
        fe = e.loc[follows]
        ok1 = bool((fe.end_reason == "arrived").all() and (fe.steps == fe.optimal_steps).all() and fe.first_suboptimal_step.isna().all())
        subopt = first_dev[~first_dev.is_optimal]
        ok2 = bool((e.loc[subopt.index].first_suboptimal_step.to_numpy() == subopt.step_index.to_numpy()).all())
        chk(f"{split}/{p}: rollouts agree with numpy step predictions on the expert path "
            f"({len(follows)} follow A* exactly, {len(subopt)} first leave it with a suboptimal move)",
            ok1 and ok2, len(e))
        rows.append({"split": split, "policy": p, "reachable_episodes": len(e), "follows_expert_path_exactly": len(follows),
                     "first_deviation_suboptimal": len(subopt), "first_deviation_other_optimal": len(first_dev) - len(subopt)})
    return pd.DataFrame(rows)


def cluster_bootstrap_ratio(num: np.ndarray, den: np.ndarray, seed: int = BOOTSTRAP_SEED) -> tuple[float, float]:
    e = len(num)
    if e < 2:
        return (float("nan"), float("nan"))
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, e, size=(TIMING_BOOTSTRAP_RESAMPLES, e))
    stats = num[idx].sum(1) / den[idx].sum(1)
    a = (1 - CI_LEVEL) / 2
    return (q(stats, a), q(stats, 1 - a))


def step_metrics_table(steps: pd.DataFrame) -> pd.DataFrame:
    rows = []
    for grp in GROUPS:
        for p in LOCAL_DET:
            d = steps[(steps.group == grp) & (steps.policy == p)]
            per_ep = d.groupby("map_seed").agg(n=("is_optimal", "size"), opt=("is_optimal", "sum"), exp=("is_expert", "sum"))
            lo, hi = cluster_bootstrap_ratio(per_ep.opt.to_numpy(float), per_ep.n.to_numpy(float))
            recalls = [float((d.pred[d.expert_action == a] == a).mean()) for a in range(8) if (d.expert_action == a).any()]
            rows.append({
                "group": grp, "policy": p, "states": len(d), "episodes": len(per_ep),
                "expert_accuracy": d.is_expert.mean(), "optimal_accuracy": d.is_optimal.mean(),
                "optimal_accuracy_ci_low": lo, "optimal_accuracy_ci_high": hi,
                "balanced_accuracy": float(np.mean(recalls)), "invalid_top1_rate_unmasked": d.unmasked_invalid.mean(),
                "episodes_all_states_optimal": int((per_ep.opt == per_ep.n).sum()),
            })
    return pd.DataFrame(rows)


# --------------------------------------------------------------------------- episode analyses


def headline(ep: pd.DataFrame) -> pd.DataFrame:
    rows = []
    for grp in GROUPS:
        for p in POLICIES:
            d = ep[(ep.group == grp) & (ep.policy == p)]
            r = d[d.reachable]
            k, n = int(r.success.sum()), len(r)
            lo, hi = wilson(k, n)
            row = {"group": grp, "policy": p, "episodes": len(d), "reachable": n, "unreachable": len(d) - n,
                   "successes": k, "success_rate": k / n, "wilson_low": lo, "wilson_high": hi}
            for reason in ["arrived", "loop", "step_limit", "no_valid_action"]:
                row[f"reachable_{reason}"] = int((r.end_reason == reason).sum())
            rows.append(row)
    return pd.DataFrame(rows)


def paired(ep: pd.DataFrame) -> pd.DataFrame:
    pairs = [("mlp", "greedy"), ("mlp", "logreg"), ("logreg", "greedy")]
    rng_seed = BOOTSTRAP_SEED
    rows = []
    for grp in GROUPS:
        piv = ep[(ep.group == grp) & ep.reachable].pivot(index="map_seed", columns="policy", values="success").sort_index()
        n = len(piv)
        rng = np.random.default_rng(rng_seed)
        idx = rng.integers(0, n, size=(BOOTSTRAP_RESAMPLES, n))
        for a, b in pairs:
            xa, xb = piv[a].to_numpy(int), piv[b].to_numpy(int)
            diff = xa - xb
            boot = diff[idx].mean(1)
            only_a = int(((xa == 1) & (xb == 0)).sum())
            only_b = int(((xa == 0) & (xb == 1)).sum())
            disc = only_a + only_b
            p_exact = binomtest(only_a, disc, 0.5).pvalue if disc > 0 else 1.0
            rows.append({
                "group": grp, "a": a, "b": b, "reachable_episodes": n,
                "both_success": int(((xa == 1) & (xb == 1)).sum()), "only_a_success": only_a, "only_b_success": only_b,
                "both_fail": int(((xa == 0) & (xb == 0)).sum()),
                "success_rate_a": xa.mean(), "success_rate_b": xb.mean(), "difference": diff.mean(),
                "diff_ci_low": q(boot, (1 - CI_LEVEL) / 2), "diff_ci_high": q(boot, 1 - (1 - CI_LEVEL) / 2),
                "mcnemar_exact_p": p_exact,
            })
    return pd.DataFrame(rows)


def breakdown(ep: pd.DataFrame) -> pd.DataFrame:
    rows = []
    for grp in GROUPS:
        d0 = ep[ep.group == grp]
        for (size, dens), d1 in d0.groupby(["grid_size", "obstacle_density"]):
            for p in POLICIES:
                d = d1[(d1.policy == p)]
                r = d[d.reachable]
                k, n = int(r.success.sum()), len(r)
                lo, hi = wilson(k, n)
                rows.append({"group": grp, "grid_size": size, "obstacle_density": dens, "policy": p,
                             "episodes": len(d), "reachable": n, "successes": k, "success_rate": k / n if n else np.nan,
                             "wilson_low": lo, "wilson_high": hi, "failures": n - k,
                             "optimal_steps_median": q(r.optimal_steps, 0.5) if n else np.nan})
    df = pd.DataFrame(rows)
    # Share of a policy's failures in the group that fall in each condition.
    tot = df.groupby(["group", "policy"]).failures.transform("sum")
    df["share_of_group_failures"] = np.where(tot > 0, df.failures / tot.where(tot > 0, 1), np.nan)
    return df


def margins(ep: pd.DataFrame) -> pd.DataFrame:
    """Success and failure share pooled over one dimension (by grid size, or by density) within a group."""
    rows = []
    for grp in GROUPS:
        d0 = ep[(ep.group == grp) & ep.reachable]
        for dim in ["grid_size", "obstacle_density"]:
            for p in POLICIES:
                dp = d0[d0.policy == p]
                fails_total = int((~dp.success).sum())
                for val, d in dp.groupby(dim):
                    k, n = int(d.success.sum()), len(d)
                    lo, hi = wilson(k, n)
                    rows.append({"group": grp, "dimension": dim, "value": val, "policy": p, "reachable": n, "successes": k,
                                 "success_rate": k / n, "wilson_low": lo, "wilson_high": hi, "failures": n - k,
                                 "share_of_group_failures": (n - k) / fails_total if fails_total else np.nan})
    return pd.DataFrame(rows)


def by_path_length(ep: pd.DataFrame) -> pd.DataFrame:
    r = ep[ep.reachable].copy()
    r["steps_bin"] = pd.cut(r.optimal_steps, STEP_BINS, right=False, labels=STEP_LABELS)
    # Matched in-distribution reference for OOD 100x100: test restricted to its densities (10-30 %).
    t = r[(r.group == "test") & r.obstacle_density.isin([0.1, 0.2, 0.3])].copy()
    t["group"] = "test_d10_30"
    rows = []
    for grp, d0 in [(g, r[r.group == g]) for g in GROUPS] + [("test_d10_30", t)]:
        for b in STEP_LABELS:
            for p in POLICIES:
                d = d0[(d0.steps_bin == b) & (d0.policy == p)]
                k, n = int(d.success.sum()), len(d)
                lo, hi = wilson(k, n)
                rows.append({"group": grp, "optimal_steps_bin": b, "policy": p, "reachable": n, "successes": k,
                             "success_rate": k / n if n else np.nan, "wilson_low": lo, "wilson_high": hi})
    return pd.DataFrame(rows)


def gap_table(ep: pd.DataFrame, step_tab: pd.DataFrame, val_acc: dict) -> pd.DataFrame:
    rows = []
    for grp in GROUPS:
        for p in LOCAL_DET:
            r = ep[(ep.group == grp) & (ep.policy == p) & ep.reachable]
            acc = float(step_tab[(step_tab.group == grp) & (step_tab.policy == p)].optimal_accuracy.iloc[0])
            k, n = int(r.success.sum()), len(r)
            rows.append({
                "group": grp, "policy": p, "reachable": n,
                "expert_path_optimal_accuracy": acc,
                "on_policy_optimal_rate": r.optimal_moves.sum() / r.steps.sum(),
                "on_policy_optimal_moves": int(r.optimal_moves.sum()), "on_policy_steps": int(r.steps.sum()),
                "success_rate": k / n,
                "independence_reference_own_group_acc": float((acc ** r.optimal_steps).mean()),
                "independence_reference_val_acc": float((val_acc[p] ** r.optimal_steps).mean()),
                "successes_with_suboptimal_move": int((r.success & r.first_suboptimal_step.notna()).sum()),
                "recovery_share_of_successes": (r.success & r.first_suboptimal_step.notna()).sum() / max(k, 1),
            })
    return pd.DataFrame(rows)


def failure_tables(ep: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    rows = []
    for grp in GROUPS:
        for p in LOCAL_DET:
            f = ep[(ep.group == grp) & (ep.policy == p) & ep.reachable & ~ep.success].copy()
            fs = f.first_suboptimal_step.astype(float)
            row = {"group": grp, "policy": p, "failures": len(f),
                   **{f"end_{r}": int((f.end_reason == r).sum()) for r in ["loop", "step_limit", "no_valid_action"]},
                   "first_suboptimal_at_step_0": int((fs == 0).sum())}
            row.update(dist_row(fs, "first_subopt_"))
            row.update(dist_row(fs / f.optimal_steps, "first_subopt_rel_"))
            row.update(dist_row(f.steps, "steps_"))
            row.update(dist_row(f.steps / f.optimal_steps, "steps_rel_"))
            row.update(dist_row(f.steps - fs, "moves_after_first_subopt_"))
            row.update(dist_row(f.optimal_steps, "optimal_steps_"))
            s = ep[(ep.group == grp) & (ep.policy == p) & ep.reachable & ep.success]
            row.update(dist_row(s.optimal_steps, "success_optimal_steps_"))
            rows.append(row)
    fail = pd.DataFrame(rows)

    # Overlap of failure sets of greedy / logreg / mlp on the same reachable episodes.
    orow, crow = [], []
    for grp in GROUPS:
        piv = ep[(ep.group == grp) & ep.reachable].pivot(index="map_seed", columns="policy", values="success")
        F = {p: ~piv[p].to_numpy(bool) for p in LOCAL_DET}
        n = len(piv)
        for g_ in [False, True]:
            for lg in [False, True]:
                for ml in [False, True]:
                    m = (F["greedy"] == g_) & (F["logreg"] == lg) & (F["mlp"] == ml)
                    orow.append({"group": grp, "greedy_fails": g_, "logreg_fails": lg, "mlp_fails": ml,
                                 "episodes": int(m.sum()), "share": m.sum() / n})
        for a in LOCAL_DET:
            for b in LOCAL_DET:
                if a == b:
                    continue
                both = int((F[a] & F[b]).sum())
                union = int((F[a] | F[b]).sum())
                crow.append({"group": grp, "a": a, "b": b, "a_failures": int(F[a].sum()), "b_failures": int(F[b].sum()),
                             "both_fail": both, "jaccard": both / union if union else np.nan,
                             "p_a_fails_given_b_fails": both / F[b].sum() if F[b].sum() else np.nan,
                             "p_a_fails_given_b_succeeds": (F[a] & ~F[b]).sum() / (~F[b]).sum() if (~F[b]).sum() else np.nan})
    return fail, pd.DataFrame(orow), pd.DataFrame(crow)


def unreachable_table(ep: pd.DataFrame) -> pd.DataFrame:
    rows = []
    for grp in GROUPS:
        for p in POLICIES:
            d = ep[(ep.group == grp) & (ep.policy == p) & ~ep.reachable]
            row = {"group": grp, "policy": p, "unreachable_episodes": len(d),
                   **{f"end_{r}": int((d.end_reason == r).sum()) for r in END_REASONS}}
            row.update(dist_row(d.steps, "steps_"))
            rows.append(row)
    return pd.DataFrame(rows)


def efficiency(ep: pd.DataFrame) -> pd.DataFrame:
    rows = []
    for grp in GROUPS:
        r = ep[(ep.group == grp) & ep.reachable].copy()
        r["driven_ratio"] = r.driven_distance_m / r.expert_driven_distance_m
        piv = r.pivot(index="map_seed", columns="policy", values="success")
        common = piv.index[piv[LOCAL_DET].all(axis=1)]
        for subset, sel in [("own_successes", None), ("common_successes", common)]:
            for p in POLICIES:
                s = r[(r.policy == p) & r.success]
                if sel is not None:
                    s = s[s.map_seed.isin(sel)]
                row = {"group": grp, "subset": subset, "policy": p,
                       "share_cost_ratio_eq_1": float((s.cost_ratio <= 1 + COST_TOL).mean()) if len(s) else np.nan}
                row.update(dist_row(s.cost_ratio, "cost_ratio_"))
                row.update(dist_row(s.driven_ratio, "driven_ratio_"))
                rows.append(row)
    return pd.DataFrame(rows)


def weighted_median(sorted_vals: np.ndarray, weights: np.ndarray) -> float:
    """Type-7 median of the multiset (sorted_vals repeated by integer weights)."""
    cw = np.cumsum(weights)
    total = cw[-1]
    h = (total - 1) * 0.5
    lo, hi = int(np.floor(h)), int(np.ceil(h))
    a = sorted_vals[np.searchsorted(cw, lo, side="right")]
    b = sorted_vals[np.searchsorted(cw, hi, side="right")]
    return float(a + (h - lo) * (b - a))


def timing_table(ep: pd.DataFrame, times: dict) -> pd.DataFrame:
    rows = []
    for grp in GROUPS:
        split = SPLIT_OF[grp]
        seeds = set(ep[(ep.group == grp) & (ep.policy == "mlp")].map_seed)
        for p in ["greedy", "random_valid", "logreg", "mlp"]:
            t = times[split]
            t = t[(t.policy == p) & t.map_seed.isin(seeds)]
            order = np.argsort(t.ms.to_numpy(), kind="stable")
            vals = t.ms.to_numpy()[order]
            ep_codes, ep_index = np.unique(t.map_seed.to_numpy()[order], return_inverse=True)
            rng = np.random.default_rng(BOOTSTRAP_SEED)
            meds = []
            for _ in range(TIMING_BOOTSTRAP_RESAMPLES):
                c = np.bincount(rng.integers(0, len(ep_codes), len(ep_codes)), minlength=len(ep_codes))
                meds.append(weighted_median(vals, c[ep_index]))
            rows.append({"group": grp, "run": split, "policy": p, "decisions": len(vals), "episodes": len(ep_codes),
                         "median_ms": q(vals, 0.5), "p95_ms": q(vals, 0.95),
                         "median_ci_low": q(meds, 0.025), "median_ci_high": q(meds, 0.975)})
    df = pd.DataFrame(rows)
    g = df[df.policy == "greedy"].set_index("group").median_ms
    df["median_vs_greedy_same_run"] = df.median_ms / df.group.map(g)
    return df


# --------------------------------------------------------------------------- figures


def style_axes(ax) -> None:
    ax.set_facecolor(SURFACE)
    ax.grid(True, color=GRID, linewidth=0.6)
    ax.set_axisbelow(True)
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    for side in ("left", "bottom"):
        ax.spines[side].set_color(AXIS)
    ax.tick_params(which="both", colors=INK_2, labelsize=8.5)
    ax.xaxis.label.set_color(INK_2)
    ax.yaxis.label.set_color(INK_2)
    ax.title.set_color(INK)


def new_fig(ncols=1, nrows=1, w=7.0, h=4.2, **kw):
    fig, axes = plt.subplots(nrows, ncols, figsize=(w, h), facecolor=SURFACE, **kw)
    for ax in np.atleast_1d(axes).ravel():
        style_axes(ax)
    return fig, axes


def save_fig(fig, name: str) -> None:
    fig.tight_layout()
    fig.savefig(FIGURES_DIR / name, dpi=150, facecolor=SURFACE, metadata={"Software": None})
    plt.close(fig)


def ci_err(d: pd.DataFrame) -> np.ndarray:
    """Wilson CI as errorbar lengths in percent (clipped at 0: the upper bound is 1 - 1e-16 at 100 %)."""
    return np.maximum(0, np.vstack([(d.success_rate - d.wilson_low) * 100, (d.wilson_high - d.success_rate) * 100]))


def legend(ax, **kw):
    kw.setdefault("fontsize", 8)
    return ax.legend(frameon=False, labelcolor=INK_2, **kw)


def fig_headline(head: pd.DataFrame) -> None:
    fig, ax = new_fig(w=9, h=4.4)
    offs = np.linspace(-0.3, 0.3, len(POLICIES))
    for i, p in enumerate(POLICIES):
        d = head[head.policy == p].set_index("group").loc[GROUPS]
        x = np.arange(len(GROUPS)) + offs[i]
        ax.errorbar(x, d.success_rate * 100, yerr=ci_err(d),
                    fmt=POLICY_MARKER[p], color=POLICY_COLOR[p], ms=6, capsize=3, linewidth=1.3, label=POLICY_LABEL[p])
    ax.set_xticks(range(len(GROUPS)), [f"{GROUP_LABEL[g]}\nn = {int(head[(head.group == g) & (head.policy == 'mlp')].reachable.iloc[0])} reachable"
                                       for g in GROUPS], fontsize=8)
    ax.axvline(0.5, color=AXIS, linewidth=1, linestyle=":")
    ax.set_ylim(-3, 103)
    ax.set_ylabel("arrived / reachable episodes (%)")
    ax.set_title("Episode success with Wilson 95% CI (val was used for model selection)", fontsize=10, loc="left")
    legend(ax, ncols=5, loc="upper center", bbox_to_anchor=(0.5, -0.17))
    save_fig(fig, "01_success_by_split.png")


def fig_conditions(br: pd.DataFrame) -> None:
    fig, axes = new_fig(3, 1, w=11, h=3.9, sharey=True)
    panels = [(20, ["test", "ood_d40"]), (50, ["test", "ood_d40"]), (100, ["ood_100"])]
    for ax, (size, grps) in zip(axes, panels):
        for p in ["greedy", "logreg", "mlp"]:
            d = br[(br.grid_size == size) & (br.policy == p) & br.group.isin(grps)].sort_values("obstacle_density")
            ax.errorbar(d.obstacle_density * 100, d.success_rate * 100,
                        yerr=ci_err(d),
                        color=POLICY_COLOR[p], marker=POLICY_MARKER[p], ms=5, capsize=2.5, linewidth=1.4, label=POLICY_LABEL[p])
        if size != 100:
            ax.axvspan(35, 45, color=GRID, alpha=0.6, linewidth=0)
            ax.text(40, 103, "OOD", fontsize=7.5, color=INK_2, ha="center")
        n = br[(br.grid_size == size) & (br.policy == "mlp") & br.group.isin(grps)].sort_values("obstacle_density")
        ax.set_xticks(n.obstacle_density * 100, [f"{d * 100:g}\nn={k}" for d, k in zip(n.obstacle_density, n.reachable)],
                      fontsize=7.5)
        ax.set_xlabel("obstacle density (%), n = reachable episodes")
        ax.set_title(f"{size}x{size}" + (" (test_ood)" if size == 100 else " (test; 40% = test_ood)"), fontsize=9.5, loc="left")
        ax.set_ylim(-4, 108)
    axes[0].set_ylabel("arrived / reachable (%)")
    legend(axes[2], loc="upper right")
    fig.suptitle("Success by grid size and density (Wilson 95% CI; A* = 100% on every reachable episode)",
                 fontsize=10, color=INK, x=0.01, ha="left")
    save_fig(fig, "02_success_by_condition.png")


def fig_gap(gap: pd.DataFrame) -> None:
    grps = ["test", "ood_100", "ood_d40"]
    fig, axes = new_fig(3, 1, w=12, h=4.3, sharey=True)
    metrics = [("expert_path_optimal_accuracy", "optimal move\non A* path\nstates"),
               ("on_policy_optimal_rate", "optimal move\non states\nit visited"),
               ("success_rate", "episode\nsuccess"),
               ("independence_reference_own_group_acc", "reference:\nacc^L\n(L = A* moves)")]
    w = 0.26
    for ax, grp in zip(axes, grps):
        for i, p in enumerate(LOCAL_DET):
            d = gap[(gap.group == grp) & (gap.policy == p)].iloc[0]
            x = np.arange(len(metrics)) + (i - 1) * w
            vals = [d[m] * 100 for m, _ in metrics]
            bars = ax.bar(x[:3], vals[:3], width=w, color=POLICY_COLOR[p], label=POLICY_LABEL[p])
            ax.bar(x[3], vals[3], width=w, facecolor="none", edgecolor=POLICY_COLOR[p], hatch="///", linewidth=1)
            del bars
        ax.set_xticks(range(len(metrics)), [lab for _, lab in metrics], fontsize=7.5)
        ax.set_title(GROUP_LABEL[grp], fontsize=9.5, loc="left")
        ax.set_ylim(0, 105)
    axes[0].set_ylabel("optimal-move rate or success (%)")
    legend(axes[0], loc="upper right")
    fig.suptitle("From step accuracy to episode success (hatched = independence reference, not a result)",
                 fontsize=10, color=INK, x=0.01, ha="left")
    save_fig(fig, "03_step_to_episode_gap.png")


def fig_path_length(pl: pd.DataFrame) -> None:
    fig, axes = new_fig(2, 1, w=10.5, h=4.0, sharey=True)
    panels = [("test", "test (in-distribution)"), ("ood_100", "test_ood 100x100")]
    x = np.arange(len(STEP_LABELS))
    for ax, (grp, title) in zip(axes, panels):
        for p in ["greedy", "logreg", "mlp"]:
            d = pl[(pl.group == grp) & (pl.policy == p)].set_index("optimal_steps_bin").loc[STEP_LABELS]
            m = d.reachable > 0
            ax.errorbar(x[m], d.success_rate[m] * 100,
                        yerr=ci_err(d[m]),
                        color=POLICY_COLOR[p], marker=POLICY_MARKER[p], ms=5, capsize=2.5, linewidth=1.4, label=POLICY_LABEL[p])
        if grp == "ood_100":
            d = pl[(pl.group == "test_d10_30") & (pl.policy == "mlp")].set_index("optimal_steps_bin").loc[STEP_LABELS]
            m = d.reachable > 0
            ax.plot(x[m], d.success_rate[m] * 100, color=POLICY_COLOR["mlp"], linestyle="--", linewidth=1.1,
                    label="MLP on test, densities 10-30%")
        n = pl[(pl.group == grp) & (pl.policy == "mlp")].set_index("optimal_steps_bin").loc[STEP_LABELS].reachable
        ax.set_xticks(x, [f"{b}\nn={int(k)}" for b, k in zip(STEP_LABELS, n)], fontsize=8)
        ax.set_xlabel("A* optimal path length (moves)")
        ax.set_title(title, fontsize=9.5, loc="left")
        ax.set_ylim(-3, 105)
    axes[0].set_ylabel("arrived / reachable (%)")
    legend(axes[1], loc="lower left")
    fig.suptitle("Success vs optimal path length (Wilson 95% CI)", fontsize=10, color=INK, x=0.01, ha="left")
    save_fig(fig, "04_success_by_path_length.png")


def fig_failures(ep: pd.DataFrame, overlap: pd.DataFrame) -> None:
    fig, axes = new_fig(2, 1, w=11, h=4.2, gridspec_kw={"width_ratios": [1.15, 1]})
    ax = axes[0]
    grps = ["test", "ood_100", "ood_d40"]
    cats = [("all three fail", (True, True, True), "#52514e"),
            ("greedy + logistic fail, MLP arrives", (True, True, False), POLICY_COLOR["mlp"]),
            ("only greedy fails", (True, False, False), "#a8e0c9"),
            ("other combinations", None, "#c3c2b7")]
    bottoms = np.zeros(len(grps))
    for label, key, color in cats:
        vals = []
        for g in grps:
            o = overlap[overlap.group == g]
            fails_any = o[o.greedy_fails | o.logreg_fails | o.mlp_fails]
            if key is None:
                named = [c[1] for c in cats if c[1] is not None]
                m = ~fails_any.apply(lambda r: (r.greedy_fails, r.logreg_fails, r.mlp_fails) in named, axis=1)
                vals.append(fails_any[m].episodes.sum())
            else:
                vals.append(o[(o.greedy_fails == key[0]) & (o.logreg_fails == key[1]) & (o.mlp_fails == key[2])].episodes.sum())
        vals = np.array(vals, dtype=float)
        n = np.array([overlap[overlap.group == g].episodes.sum() for g in grps], dtype=float)
        ax.bar(range(len(grps)), vals / n * 100, bottom=bottoms, color=color, label=label, width=0.6)
        bottoms += vals / n * 100
    ax.set_xticks(range(len(grps)), [GROUP_LABEL[g].replace(" (", "\n(") for g in grps], fontsize=8)
    ax.set_ylabel("share of reachable episodes (%)")
    ax.set_ylim(0, 100)
    ax.set_title("Episodes where >= 1 of greedy / logistic / MLP fails", fontsize=9.5, loc="left")
    legend(ax, loc="upper left", fontsize=7.5, ncols=2)
    ax = axes[1]
    for p in LOCAL_DET:
        f = ep[ep.group.isin(["test", "ood_100", "ood_d40"]) & (ep.policy == p) & ep.reachable & ~ep.success]
        rel = np.sort((f.first_suboptimal_step / f.optimal_steps).to_numpy(float))
        ax.step(rel, np.arange(1, len(rel) + 1) / len(rel), where="post", color=POLICY_COLOR[p], linewidth=1.6,
                label=f"{POLICY_LABEL[p]} (n={len(rel)} loops)")
    ax.set_xlabel("first suboptimal move / optimal path length (moves)")
    ax.set_ylabel("cumulative share of failed episodes")
    ax.set_title("Where the first mistake of a failed episode is (test + both OOD)", fontsize=9.5, loc="left")
    legend(ax, loc="lower right")
    save_fig(fig, "05_failures.png")


def fig_efficiency(eff: pd.DataFrame, ep: pd.DataFrame, timing: pd.DataFrame) -> None:
    fig, axes = new_fig(2, 1, w=10.5, h=4.0)
    ax = axes[0]
    common = {}
    for grp in ["test"]:
        r = ep[(ep.group == grp) & ep.reachable]
        piv = r.pivot(index="map_seed", columns="policy", values="success")
        common[grp] = piv.index[piv[LOCAL_DET].all(axis=1)]
    for p in LOCAL_DET:
        s = ep[(ep.group == "test") & (ep.policy == p) & ep.success & ep.map_seed.isin(common["test"])]
        x = np.sort(s.cost_ratio.to_numpy(float))
        ax.step(x, np.arange(1, len(x) + 1) / len(x), where="post", color=POLICY_COLOR[p], linewidth=1.6, label=POLICY_LABEL[p])
    ax.set_xlabel("path cost / A* optimal cost")
    ax.set_ylabel("cumulative share of episodes")
    ax.set_title(f"test: cost ratio on the {len(common['test'])} episodes all three reach", fontsize=9.5, loc="left")
    legend(ax, loc="lower right")
    ax = axes[1]
    pols = ["greedy", "random_valid", "logreg", "mlp"]
    grps = ["test", "ood_100", "ood_d40"]
    w = 0.2
    for i, p in enumerate(pols):
        d = timing[(timing.policy == p)].set_index("group").loc[grps]
        x = np.arange(len(grps)) + (i - 1.5) * w
        ax.bar(x, d.median_ms * 1000, width=w, color=POLICY_COLOR[p], label=POLICY_LABEL[p])
        ax.errorbar(x, d.p95_ms * 1000, fmt="_", color=INK_2, ms=8, linewidth=0)
    ax.set_yscale("log")
    ax.set_xticks(range(len(grps)), [GROUP_LABEL[g].replace(" (", "\n(") for g in grps], fontsize=8)
    ax.set_ylabel("decision time per move (microseconds, log)")
    ax.set_title("Decision time: median (bar), p95 (tick); this PC, Node.\n"
                 "test and test_ood are separate runs: compare policies within a run", fontsize=9, loc="left")
    legend(ax, loc="upper left", fontsize=7.5)
    save_fig(fig, "06_efficiency_and_timing.png")


# --------------------------------------------------------------------------- main


def main() -> int:
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    FIGURES_DIR.mkdir(parents=True, exist_ok=True)
    plt.rcParams.update({"font.family": "DejaVu Sans", "hatch.linewidth": 0.8})
    chk = Checks()
    manifest = read_json(DATA_DIR / "manifest.json")
    chk("manifest window/goal layout matches script constants",
        manifest["window_size"] == WINDOW_SIZE and manifest["window_cells"] == WINDOW_CELLS
        and manifest["goal_features"] == GOAL_FEATURES and manifest["goal_distance_clip"] == GOAL_DISTANCE_CLIP
        and manifest["actions"] == ACTION_NAMES, 1)

    ep_frames, times, summaries, samples, windows, goals = [], {}, {}, {}, {}, {}
    for split in EVAL_SPLITS:
        ep, t, sm = load_eval(split)
        s, de, w, g = load_samples(split, manifest, chk)
        chk(f"{split}: summary.json dataset manifest hash == sha256(manifest.json)",
            sm["dataset"]["manifest_sha256"] == sha256(DATA_DIR / "manifest.json"), 1)
        chk(f"{split}: summary.json final flag is {split != 'val'}", sm["final"] == (split != "val"), 1)
        check_files_and_models(chk, split, sm)
        check_episodes(chk, split, ep, de, s)
        check_times(chk, split, ep, t)
        check_summary(chk, split, ep, t, sm)
        ep_frames.append(ep)
        times[split], summaries[split], samples[split], windows[split], goals[split] = t, sm, s, w, g
    ep = pd.concat(ep_frames, ignore_index=True)
    ep["group"] = assign_group(ep)
    ood = ep[ep.split == "test_ood"]
    chk("test_ood: every episode is in exactly one of 100x100 (10-30%) or 40% (20, 50)",
        bool(((ood.grid_size == 100) ^ (ood.obstacle_density == 0.4)).all()
             and ood[ood.grid_size == 100].obstacle_density.isin([0.1, 0.2, 0.3]).all()
             and ood[ood.obstacle_density == 0.4].grid_size.isin([20, 50]).all()), len(ood))
    chk("all policies cover the same episodes within each split (pairing)",
        bool(ep.groupby(["split", "map_seed"]).policy.nunique().eq(len(POLICIES)).all()), len(ep))

    models = {p: read_json(MODELS_DIR / f"{mid}.json") for p, mid in LEARNED.items()}
    parity = {p: read_json(MODELS_DIR / f"{mid}.parity.json") for p, mid in LEARNED.items()}
    for p, m in models.items():
        chk(f"{p}: model format robot-lab-policy@1, feature version matches dataset",
            m["format"] == "robot-lab-policy@1" and m["feature_version"] == manifest["feature_version"]
            and m["actions"] == ACTION_NAMES and m["input_length"] == WINDOW_CELLS + GOAL_FEATURES, 1)
    steps = step_predictions(chk, models, samples, windows, goals)
    steps["group"] = assign_group(steps)
    check_step_level(chk, steps, models, summaries, parity)
    consistency = check_rollout_consistency(chk, steps, ep)

    checks = chk.frame()
    write_csv(checks, "integrity_checks.csv")
    if not checks.passed.all():
        print(checks[~checks.passed].to_string(), file=sys.stderr)
        raise CheckFailed(f"{int((~checks.passed).sum())} integrity check(s) failed")

    # ------------------------------------------------------------------ analyses
    val_acc = {p: float(steps[(steps.split == "val") & (steps.policy == p)].is_optimal.mean()) for p in LOCAL_DET}
    head = headline(ep)
    pair = paired(ep)
    step_tab = step_metrics_table(steps)
    gap = gap_table(ep, step_tab, val_acc)
    br = breakdown(ep)
    marg = margins(ep)
    pl = by_path_length(ep)
    fail, overlap, cond = failure_tables(ep)
    unreach = unreachable_table(ep)
    eff = efficiency(ep)
    timing = timing_table(ep, times)

    write_csv(head, "success_headline.csv")
    write_csv(pair, "paired_comparison.csv")
    write_csv(step_tab, "step_metrics.csv")
    write_csv(consistency, "rollout_step_consistency.csv")
    write_csv(gap, "step_to_episode_gap.csv")
    write_csv(br, "success_by_condition.csv")
    write_csv(marg, "success_by_size_or_density.csv")
    write_csv(pl, "success_by_path_length.csv")
    write_csv(fail, "failures_reachable.csv")
    write_csv(overlap, "failure_overlap.csv")
    write_csv(cond, "failure_overlap_pairs.csv")
    write_csv(unreach, "unreachable_outcomes.csv")
    write_csv(eff, "efficiency.csv")
    write_csv(timing, "decision_time.csv")

    def rec(df, keys):
        return {"/".join(str(r[k]) for k in keys): {c: r[c] for c in df.columns if c not in keys} for _, r in df.iterrows()}

    exclusions = {}
    for grp in GROUPS:
        e = ep[(ep.group == grp) & (ep.policy == "expert_astar")]
        exclusions[grp] = {"episodes": len(e), "unreachable_excluded_from_success_and_step_metrics": int((~e.reachable).sum())}
    summary = {
        "inputs": {
            "eval_runs": {s: {"git_commit": summaries[s]["environment"]["git_commit"], "git_dirty": summaries[s]["environment"]["git_dirty"],
                              "final": summaries[s]["final"], "node": summaries[s]["environment"]["node_version"],
                              "cpu": summaries[s]["environment"]["cpu"], "eval_schema_version": summaries[s]["eval_schema_version"]}
                          for s in EVAL_SPLITS},
            "dataset_manifest_sha256": sha256(DATA_DIR / "manifest.json"),
            "models": {p: {"file": f"models/{mid}.json", "sha256": sha256(MODELS_DIR / f"{mid}.json")} for p, mid in LEARNED.items()},
        },
        "integrity": {"checks": len(checks), "passed": int(checks.passed.sum())},
        "bootstrap": {"seed": BOOTSTRAP_SEED, "paired_resamples": BOOTSTRAP_RESAMPLES,
                      "cluster_resamples": TIMING_BOOTSTRAP_RESAMPLES, "unit": "episode"},
        "exclusions": exclusions,
        "headline": rec(head, ["group", "policy"]),
        "paired": rec(pair, ["group", "a", "b"]),
        "step_metrics": rec(step_tab, ["group", "policy"]),
        "val_step_optimal_accuracy": val_acc,
        "step_to_episode_gap": rec(gap, ["group", "policy"]),
        "rollout_step_consistency": rec(consistency, ["split", "policy"]),
        "failures_reachable": rec(fail, ["group", "policy"]),
        "failure_overlap": rec(overlap, ["group", "greedy_fails", "logreg_fails", "mlp_fails"]),
        "failure_overlap_pairs": rec(cond, ["group", "a", "b"]),
        "unreachable": rec(unreach, ["group", "policy"]),
        "efficiency": rec(eff, ["group", "subset", "policy"]),
        "decision_time": rec(timing, ["group", "policy"]),
        "success_by_condition": rec(br, ["group", "grid_size", "obstacle_density", "policy"]),
        "success_by_size_or_density": rec(marg, ["group", "dimension", "value", "policy"]),
        "success_by_path_length": rec(pl, ["group", "optimal_steps_bin", "policy"]),
    }
    (RESULTS_DIR / "summary.json").write_text(json.dumps(r6(summary), indent=2, ensure_ascii=False) + "\n",
                                              encoding="utf-8", newline="\n")

    fig_headline(head)
    fig_conditions(br)
    fig_gap(gap)
    fig_path_length(pl)
    fig_failures(ep, overlap)
    fig_efficiency(eff, ep, timing)

    print(f"integrity: {summary['integrity']['passed']}/{summary['integrity']['checks']} checks passed")
    for grp in GROUPS:
        for p in POLICIES:
            r = head[(head.group == grp) & (head.policy == p)].iloc[0]
            print(f"{grp:8s} {p:13s} {r.successes:4d}/{r.reachable:<4d} {r.success_rate:7.2%} "
                  f"[{r.wilson_low:.2%}, {r.wilson_high:.2%}]")
    for r in pair.itertuples():
        print(f"paired {r.group:8s} {r.a}-{r.b}: diff {r.difference:+.4f} [{r.diff_ci_low:+.4f}, {r.diff_ci_high:+.4f}] "
              f"only_a {r.only_a_success} only_b {r.only_b_success} p={r.mcnemar_exact_p:.3g}")
    print(f"wrote {RESULTS_DIR.relative_to(ROOT).as_posix()} and {FIGURES_DIR.relative_to(ROOT).as_posix()}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except CheckFailed as exc:
        print(f"INTEGRITY CHECK FAILED: {exc}", file=sys.stderr)
        sys.exit(1)
