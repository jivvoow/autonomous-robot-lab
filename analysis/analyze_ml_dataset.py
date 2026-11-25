"""Imitation-learning dataset ml-v1: integrity checks and descriptive analysis (Phase 10-3).

Reads data/ml/ml-v1 (produced by `npm run ml:data`) and writes every number quoted in
docs/ML_DATASET.md:

    analysis/ml_dataset/results/*.csv          tidy tables
    analysis/ml_dataset/results/summary.json   headline numbers
    analysis/ml_dataset/figures/*.png          charts (6)

Run from the repository root:

    analysis/.venv/Scripts/python analysis/analyze_ml_dataset.py [--data data/ml/ml-v1]

Descriptive only: no model is trained or evaluated here. The script is deterministic (fixed
bootstrap seed, no timestamps in outputs) and exits non-zero if any integrity check fails.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
from scipy.stats import ks_2samp  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "analysis" / "ml_dataset"
RESULTS_DIR = OUT_DIR / "results"
FIGURES_DIR = OUT_DIR / "figures"
DEFAULT_DATA = ROOT / "data" / "ml" / "ml-v1"

SPLITS = ["train", "val", "test", "test_ood"]
FILES = ["samples.csv", "windows.u8", "goal.f32", "episodes.csv"]

# Mirrors src/ml/schema.ts (checked against the manifest at start-up).
WINDOW_SIZE = 11
WINDOW_RADIUS = 5
WINDOW_CELLS = 121
CENTRE_INDEX = 60
GOAL_FEATURES = 6
GOAL_DISTANCE_CLIP = 32
ACTION_NAMES = ["E", "SE", "S", "SW", "W", "NW", "N", "NE"]
ACTION_DELTAS = np.array([(1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1)])
IS_DIAGONAL = np.array([(dc != 0 and dr != 0) for dc, dr in ACTION_DELTAS])
ACTION_COST = np.where(IS_DIAGONAL, np.sqrt(2.0), 1.0)
SYMMETRY_NAMES = ["id", "rot90", "rot180", "rot270", "flipH", "flipV", "transpose", "antiTranspose"]
SYMMETRY_MAPS = [
    lambda c, r: (c, r),
    lambda c, r: (-r, c),
    lambda c, r: (-c, -r),
    lambda c, r: (r, -c),
    lambda c, r: (-c, r),
    lambda c, r: (c, -r),
    lambda c, r: (r, c),
    lambda c, r: (-r, -c),
]

# Path costs are sums of 1 and sqrt(2) computed in float64 by two code paths.
COST_TOL = 1e-9
# Goal features are float32; recomputing them in float64 then casting may differ in the last ulp.
GOAL_TOL = 1e-6
BOOTSTRAP_SEED = 20261125
BOOTSTRAP_RESAMPLES = 2000
CI_LEVEL = 0.95
# Octile distance bins (cells); 32 is GOAL_DISTANCE_CLIP, 5 the window radius.
DIST_BINS = [1, 2, 4, 8, 16, 32, 64, np.inf]
DIST_LABELS = ["1-2", "2-4", "4-8", "8-16", "16-32", "32-64", "64+"]
QUANTILES = [0.1, 0.25, 0.5, 0.75, 0.9]

# Evaluation groups. test_ood holds two separate shifts (see split_configs), reported apart.
GROUPS = ["train", "val", "test", "ood_100", "ood_d40"]
GROUP_LABEL = {
    "train": "train",
    "val": "val",
    "test": "test",
    "ood_100": "test_ood 100x100",
    "ood_d40": "test_ood 40%",
}
# Reference categorical palette (same hues as analysis/analyze_benchmark.py), fixed per group.
GROUP_COLOR = {
    "train": "#2a78d6",
    "val": "#1baf7a",
    "test": "#eda100",
    "ood_100": "#eb6834",
    "ood_d40": "#e87ba4",
}
TRAIN_AUG_COLOR = "#86b6ef"
# Density is ordinal: one-hue ramp, light -> dark.
DENSITY_COLOR = {0.05: "#b9d4f5", 0.1: "#86b6ef", 0.2: "#4f93e2", 0.3: "#2a78d6", 0.4: "#104281"}
SIZE_COLOR = {20: "#86b6ef", 50: "#2a78d6", 100: "#104281"}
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


def popcount8(x: np.ndarray) -> np.ndarray:
    x = np.asarray(x, dtype=np.int64)
    return sum(((x >> b) & 1) for b in range(8))


def octile(dc, dr):
    a = np.abs(dc).astype(float)
    b = np.abs(dr).astype(float)
    return np.maximum(a, b) + (np.sqrt(2.0) - 1.0) * np.minimum(a, b)


def quantile_row(x, prefix: str = "") -> dict:
    x = np.asarray(x, dtype=float)
    out = {f"{prefix}n": int(len(x))}
    if len(x) == 0:
        return out
    out[f"{prefix}mean"] = float(x.mean())
    out[f"{prefix}min"] = float(x.min())
    for q in QUANTILES:
        out[f"{prefix}p{int(q * 100)}"] = float(np.quantile(x, q))
    out[f"{prefix}max"] = float(x.max())
    return out


def cluster_ratio_ci(num_per_ep: np.ndarray, den_per_ep: np.ndarray) -> tuple[float, float]:
    """Percentile bootstrap over episodes (states in one episode are not independent)."""
    e = len(num_per_ep)
    if e < 2:
        return (float("nan"), float("nan"))
    rng = np.random.default_rng(BOOTSTRAP_SEED)
    idx = rng.integers(0, e, size=(BOOTSTRAP_RESAMPLES, e))
    stats = num_per_ep[idx].sum(1) / den_per_ep[idx].sum(1)
    a = (1 - CI_LEVEL) / 2
    return (float(np.quantile(stats, a)), float(np.quantile(stats, 1 - a)))


def wilson(k: int, n: int) -> tuple[float, float]:
    z = 1.959963984540054
    if n == 0:
        return (float("nan"), float("nan"))
    p = k / n
    d = 1 + z**2 / n
    c = (p + z**2 / (2 * n)) / d
    h = z * np.sqrt(p * (1 - p) / n + z**2 / (4 * n**2)) / d
    return (max(0.0, c - h), min(1.0, c + h))


def tvd(p: np.ndarray, q: np.ndarray) -> float:
    return float(0.5 * np.abs(p / p.sum() - q / q.sum()).sum())


# --------------------------------------------------------------------------- symmetry tables


def action_index(dc: int, dr: int) -> int:
    for a, (c, r) in enumerate(ACTION_DELTAS):
        if c == dc and r == dr:
            return a
    raise ValueError((dc, dr))


ACTION_PERM = np.array([[action_index(*f(int(c), int(r))) for c, r in ACTION_DELTAS] for f in SYMMETRY_MAPS])


def window_source_index(f) -> np.ndarray:
    """src such that W_sym[:, i] = W_id[:, src[i]] (the transformed window of the transformed map)."""
    src = np.empty(WINDOW_CELLS, dtype=np.int64)
    for r in range(-WINDOW_RADIUS, WINDOW_RADIUS + 1):
        for c in range(-WINDOW_RADIUS, WINDOW_RADIUS + 1):
            c2, r2 = f(c, r)
            src[(r2 + WINDOW_RADIUS) * WINDOW_SIZE + (c2 + WINDOW_RADIUS)] = (r + WINDOW_RADIUS) * WINDOW_SIZE + (
                c + WINDOW_RADIUS
            )
    return src


WINDOW_SRC = [window_source_index(f) for f in SYMMETRY_MAPS]


def transform_mask(mask: np.ndarray, s: int) -> np.ndarray:
    out = np.zeros_like(mask)
    for a in range(8):
        out |= ((mask >> a) & 1) << ACTION_PERM[s][a]
    return out


def window_action_mask(windows: np.ndarray) -> np.ndarray:
    """Legal-move mask from the window alone (same rule as windowActionMask in src/ml/features.ts)."""
    def free(dc, dr):
        return windows[:, CENTRE_INDEX + dr * WINDOW_SIZE + dc] == 0

    mask = np.zeros(len(windows), dtype=np.int64)
    for a, (dc, dr) in enumerate(ACTION_DELTAS):
        ok = free(dc, dr)
        if dc != 0 and dr != 0:
            ok &= free(dc, 0) & free(0, dr)
        mask |= ok.astype(np.int64) << a
    return mask


# --------------------------------------------------------------------------- load + checks


class Checks:
    def __init__(self):
        self.rows = []

    def __call__(self, name: str, ok: bool, n: int, detail: str = "") -> None:
        self.rows.append({"check": name, "passed": bool(ok), "n_checked": int(n), "detail": detail})

    def frame(self) -> pd.DataFrame:
        return pd.DataFrame(self.rows)


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load_and_check(data_dir: Path):
    chk = Checks()
    manifest = json.loads((data_dir / "manifest.json").read_text(encoding="utf-8"))

    chk("manifest window/goal layout matches script constants",
        manifest["window_size"] == WINDOW_SIZE and manifest["window_cells"] == WINDOW_CELLS
        and manifest["goal_features"] == GOAL_FEATURES and manifest["goal_distance_clip"] == GOAL_DISTANCE_CLIP
        and manifest["actions"] == ACTION_NAMES and manifest["symmetries"] == SYMMETRY_NAMES, 1)

    hash_rows = []
    for split in SPLITS:
        for f in FILES:
            p = data_dir / split / f
            exp = manifest["files"][split][f]
            size = p.stat().st_size
            digest = sha256(p)
            hash_rows.append({"split": split, "file": f, "bytes": size, "sha256": digest,
                              "manifest_bytes": exp["bytes"], "manifest_sha256": exp["sha256"],
                              "match": size == exp["bytes"] and digest == exp["sha256"]})
    hashes = pd.DataFrame(hash_rows)
    chk("16 data files: bytes and SHA-256 equal manifest.files", bool(hashes.match.all()), len(hashes),
        "; ".join(f"{r.split}/{r.file}" for r in hashes.itertuples() if not r.match))
    if not hashes.match.all():
        # Nothing below is meaningful on files that are not the documented dataset.
        raise CheckFailed("file size/hash mismatch:\n" + hashes[~hashes.match].to_string())

    samples, episodes, windows, goals = {}, {}, {}, {}
    for split in SPLITS:
        d = data_dir / split
        s = pd.read_csv(d / "samples.csv", dtype={"map_id": str})
        e = pd.read_csv(d / "episodes.csv", dtype={"map_id": str})
        n = len(s)
        wb = np.fromfile(d / "windows.u8", dtype=np.uint8)
        gb = np.fromfile(d / "goal.f32", dtype="<f4")
        c = manifest["counts"][split]
        chk(f"{split}: samples rows == windows bytes/121 == goal bytes/24 == counts.samples",
            wb.size == n * WINDOW_CELLS and gb.size == n * GOAL_FEATURES and n == c["samples"], n,
            f"rows {n}, windows {wb.size / WINDOW_CELLS}, goals {gb.size / GOAL_FEATURES}, manifest {c['samples']}")
        samples[split] = s
        episodes[split] = e
        windows[split] = wb.reshape(n, WINDOW_CELLS)
        goals[split] = gb.reshape(n, GOAL_FEATURES)
    return manifest, chk, hashes, samples, episodes, windows, goals


def run_checks(manifest, chk: Checks, samples, episodes, windows, goals) -> None:
    cfgs = manifest["split_configs"]
    for split in SPLITS:
        s, e, w, g = samples[split], episodes[split], windows[split], goals[split]
        c = manifest["counts"][split]
        aug = split == "train"
        n_sym = 8 if aug else 1

        # ---- episodes vs manifest and config
        chk(f"{split}: episodes rows == counts.maps", len(e) == c["maps"], len(e), f"{len(e)} vs {c['maps']}")
        failed = int((e.generation_status != "ok").sum())
        chk(f"{split}: failed maps == counts.failed", failed == c["failed"], len(e), f"{failed}")
        reach = e.reachable.astype(str).str.lower() == "true"
        chk(f"{split}: reachable/unreachable == counts", int(reach.sum()) == c["reachable"]
            and int((~reach).sum()) == c["unreachable"], len(e), f"{int(reach.sum())}/{int((~reach).sum())}")
        chk(f"{split}: sum(states) == counts.states and samples == states x {n_sym}",
            int(e.states.sum()) == c["states"] and c["samples"] == c["states"] * n_sym, len(e))
        chk(f"{split}: split column constant", (e.split == split).all() and (s.split == split).all(), len(e) + len(s))
        chk(f"{split}: map_id unique", e.map_id.is_unique, len(e))
        conds = []
        for cfg in cfgs:
            if cfg["split"] != split:
                continue
            for gsz in cfg["grid_sizes"]:
                for dens in cfg["obstacle_densities"]:
                    conds.append((gsz, dens, cfg["maps_per_condition"]))
        per = e.groupby(["grid_size", "obstacle_density"]).size()
        ok = len(per) == len(conds) and all(per.get((gsz, dens), -1) == m for gsz, dens, m in conds)
        chk(f"{split}: maps per (grid, density) == split_configs", ok, len(e), per.to_dict().__repr__())
        r_e, u_e = e[reach], e[~reach]
        chk(f"{split}: reachable episodes have states == path_cells - 1 >= 1 and optimal_cost",
            (r_e.states == r_e.path_cells - 1).all() and (r_e.states >= 1).all() and r_e.optimal_cost.notna().all(),
            len(r_e))
        chk(f"{split}: unreachable episodes have states == 0, no path_cells/optimal_cost",
            (u_e.states == 0).all() and u_e.path_cells.isna().all() and u_e.optimal_cost.isna().all(), len(u_e))

        # ---- samples structure
        if aug:
            blocks = len(s) // 8
            ok = len(s) % 8 == 0 and (s.symmetry.to_numpy() == np.tile(np.arange(8), blocks)).all()
            key = s[["map_id", "step_index", "col", "row", "goal_col", "goal_row", "cost_to_go"]].to_numpy()
            same = (key.reshape(blocks, 8, -1) == key.reshape(blocks, 8, -1)[:, :1, :]).all()
            chk("train: rows come in blocks of 8 symmetries (0..7) of the same state", bool(ok and same), len(s))
        else:
            chk(f"{split}: symmetry == 0 for every row (not augmented)", (s.symmetry == 0).all(), len(s))
        ep = e.set_index("map_id")
        j = s.join(ep[["map_seed", "grid_size", "obstacle_density", "start_col", "start_row", "goal_col", "goal_row",
                       "optimal_cost", "states"]].add_suffix("_ep"), on="map_id")
        chk(f"{split}: every sample joins to one episode with equal seed/size/density/goal",
            j.map_seed_ep.notna().all() and (j.map_seed == j.map_seed_ep).all() and (j.grid_size == j.grid_size_ep).all()
            and (j.obstacle_density == j.obstacle_density_ep).all() and (j.goal_col == j.goal_col_ep).all()
            and (j.goal_row == j.goal_row_ep).all(), len(s))
        cnt = s.groupby("map_id").size()
        chk(f"{split}: samples per map == states x {n_sym}",
            (cnt == ep.loc[cnt.index, "states"] * n_sym).all() and set(cnt.index) == set(ep.index[ep.states > 0]),
            len(cnt))

        # ---- labels
        exp_bit = (s.optimal_mask.to_numpy() >> s.expert_action.to_numpy()) & 1
        opt, val = s.optimal_mask.to_numpy(), s.valid_mask.to_numpy()
        chk(f"{split}: expert_action in optimal_mask", bool((exp_bit == 1).all()), len(s),
            f"{int((exp_bit != 1).sum())} rows")
        chk(f"{split}: optimal_mask subset of valid_mask", bool(((opt & ~val) == 0).all()), len(s),
            f"{int(((opt & ~val) != 0).sum())} rows")
        chk(f"{split}: expert_action in 0..7, masks in 1..255",
            s.expert_action.between(0, 7).all() and s.optimal_mask.between(1, 255).all()
            and s.valid_mask.between(1, 255).all(), len(s))

        # ---- window
        chk(f"{split}: window values in {{0,1}}", bool((w <= 1).all()), w.size)
        chk(f"{split}: window centre cell == 0", bool((w[:, CENTRE_INDEX] == 0).all()), len(w))
        wmask = window_action_mask(w)
        chk(f"{split}: valid_mask == legal moves recomputed from the window", bool((wmask == val).all()), len(s),
            f"{int((wmask != val).sum())} rows")

        # ---- goal features recomputed from coordinates (after the row's symmetry)
        dc0 = (s.goal_col - s.col).to_numpy()
        dr0 = (s.goal_row - s.row).to_numpy()
        dc = np.empty_like(dc0)
        dr = np.empty_like(dr0)
        sym = s.symmetry.to_numpy()
        for k, f in enumerate(SYMMETRY_MAPS):
            m = sym == k
            dc[m], dr[m] = f(dc0[m], dr0[m])
        norm = np.sqrt(dc.astype(float) ** 2 + dr.astype(float) ** 2)
        with np.errstate(invalid="ignore", divide="ignore"):
            ux = np.where(norm == 0, 0.0, dc / norm)
            uy = np.where(norm == 0, 0.0, dr / norm)
        expect = np.stack([
            ux, uy,
            np.minimum(octile(dc, dr) / GOAL_DISTANCE_CLIP, 1.0),
            np.clip(dc, -WINDOW_RADIUS, WINDOW_RADIUS) / WINDOW_RADIUS,
            np.clip(dr, -WINDOW_RADIUS, WINDOW_RADIUS) / WINDOW_RADIUS,
            ((np.abs(dc) <= WINDOW_RADIUS) & (np.abs(dr) <= WINDOW_RADIUS)).astype(float),
        ], axis=1).astype(np.float32)
        err = np.abs(g.astype(float) - expect.astype(float)).max()
        chk(f"{split}: goal features == recomputed from (col,row,goal,symmetry)", bool(err <= GOAL_TOL), len(s),
            f"max abs err {err:.3g}")
        chk(f"{split}: no state on the goal (norm > 0)", bool((norm > 0).all()), len(s))

        # ---- trajectory consistency (identity rows, original coordinates)
        ident = s[s.symmetry == 0].sort_values(["map_id", "step_index"], kind="stable")
        ident_dc = ACTION_DELTAS[ident.expert_action.to_numpy(), 0]
        ident_dr = ACTION_DELTAS[ident.expert_action.to_numpy(), 1]
        nxt_col = ident.col.to_numpy() + ident_dc
        nxt_row = ident.row.to_numpy() + ident_dr
        mid = ident.map_id.to_numpy()
        same_next = np.r_[mid[1:] == mid[:-1], False]
        last = ~same_next
        steps_ok = (ident.groupby("map_id").step_index.apply(lambda x: (x.to_numpy() == np.arange(len(x))).all())).all()
        follow = ((nxt_col[:-1] == ident.col.to_numpy()[1:]) & (nxt_row[:-1] == ident.row.to_numpy()[1:]))[same_next[:-1]]
        ends = (nxt_col[last] == ident.goal_col.to_numpy()[last]) & (nxt_row[last] == ident.goal_row.to_numpy()[last])
        chk(f"{split}: expert path is contiguous (step k + action == step k+1, last + action == goal), steps 0..n-1",
            bool(steps_ok and follow.all() and ends.all()), len(ident))
        ctg = ident.cost_to_go.to_numpy()
        step_cost = ACTION_COST[ident.expert_action.to_numpy()]
        dec = (ctg[:-1] - ctg[1:] - step_cost[:-1])[same_next[:-1]]
        chk(f"{split}: cost_to_go drops by the expert action cost each step and equals it on the last step",
            bool(np.abs(dec).max() <= COST_TOL and np.abs(ctg[last] - step_cost[last]).max() <= COST_TOL), len(ident),
            f"max err {max(np.abs(dec).max(), np.abs(ctg[last] - step_cost[last]).max()):.3g}")
        first = ident[ident.step_index == 0].set_index("map_id")
        epr = ep.loc[first.index]
        chk(f"{split}: step 0 == episode start and cost_to_go == optimal_cost",
            (first.col == epr.start_col).all() and (first.row == epr.start_row).all()
            and bool(np.abs(first.cost_to_go - epr.optimal_cost).max() <= COST_TOL), len(first))
        chk(f"{split}: optimal_cost >= octile(start, goal) (A* cost is never below the heuristic)",
            bool((epr.optimal_cost.to_numpy() + COST_TOL >= octile(epr.goal_col - epr.start_col,
                                                                  epr.goal_row - epr.start_row)).all()), len(epr))

        # ---- D4 augmentation consistency (train)
        if aug:
            idw = w[0::8]
            ida = s.expert_action.to_numpy()[0::8]
            ido = opt[0::8]
            idv = val[0::8]
            ok_w = ok_a = ok_m = True
            for k in range(8):
                ok_w &= bool((w[k::8] == idw[:, WINDOW_SRC[k]]).all())
                ok_a &= bool((s.expert_action.to_numpy()[k::8] == ACTION_PERM[k][ida]).all())
                ok_m &= bool((opt[k::8] == transform_mask(ido, k)).all() and (val[k::8] == transform_mask(idv, k)).all())
            chk("train: symmetry k window == identity window permuted by k", ok_w, len(s))
            chk("train: symmetry k expert_action == identity action mapped by k", ok_a, len(s))
            chk("train: symmetry k optimal/valid masks == identity masks mapped by k", ok_m, len(s))

    # ---- cross-split map_id overlap (recomputed)
    ids = {sp: set(episodes[sp].map_id) for sp in SPLITS}
    for i, a in enumerate(SPLITS):
        for b in SPLITS[i + 1:]:
            chk(f"map_id overlap {a} x {b} == 0", len(ids[a] & ids[b]) == 0, len(ids[a]) + len(ids[b]))
    bench = ROOT / manifest["benchmark_v1_maps"]["file"]
    if bench.exists():
        bids = set(pd.read_csv(bench, dtype={"map_id": str}).map_id)
        chk("benchmark v1 maps.csv has manifest.benchmark_v1_maps.map_ids ids",
            len(bids) == manifest["benchmark_v1_maps"]["map_ids"], len(bids))
        for sp in SPLITS:
            chk(f"map_id overlap {sp} x bench-v1 == 0", len(ids[sp] & bids) == 0, len(ids[sp]))
    chk("manifest leakage.hard_failures empty", len(manifest["leakage"]["hard_failures"]) == 0, 1)
    chk("manifest verification issues empty", all(len(v["issues"]) == 0 for v in manifest["verification"].values()), 4)


# --------------------------------------------------------------------------- derived frame


def build_states(samples, episodes, windows, goals) -> tuple[pd.DataFrame, pd.DataFrame]:
    """One row per (split, state, symmetry) with derived columns; `raw` marks identity rows."""
    frames = []
    for split in SPLITS:
        s = samples[split].copy()
        w = windows[split]
        g = goals[split]
        gs = s.grid_size.to_numpy()
        col, row = s.col.to_numpy(), s.row.to_numpy()
        off = np.arange(-WINDOW_RADIUS, WINDOW_RADIUS + 1)
        in_c = ((col[:, None] + off[None, :]) >= 0) & ((col[:, None] + off[None, :]) < gs[:, None])
        in_r = ((row[:, None] + off[None, :]) >= 0) & ((row[:, None] + off[None, :]) < gs[:, None])
        n_in = in_c.sum(1) * in_r.sum(1)
        blocked = w.sum(1).astype(np.int64)
        s["out_of_map_cells"] = WINDOW_CELLS - n_in
        s["obstacle_cells"] = blocked - s.out_of_map_cells
        # In-map share excludes the robot cell (always free by construction).
        s["occupancy"] = s.obstacle_cells / (n_in - 1)
        s["out_of_map_share"] = s.out_of_map_cells / WINDOW_CELLS
        s["octile_to_goal"] = octile(s.goal_col - s.col, s.goal_row - s.row)
        s["goal_in_window"] = g[:, 5] == 1
        s["dist_clipped"] = g[:, 2] >= 1
        s["n_opt"] = popcount8(s.optimal_mask)
        s["n_valid"] = popcount8(s.valid_mask)
        s["expert_diag"] = IS_DIAGONAL[s.expert_action.to_numpy()]
        s["raw"] = s.symmetry == 0
        if split == "test_ood":
            s["group"] = np.where(s.grid_size == 100, "ood_100", "ood_d40")
        else:
            s["group"] = split
        # Out-of-map window cells must be blocked (identity rows: window is in map coordinates).
        ident = s.symmetry.to_numpy() == 0
        outside = ~(in_r[:, :, None] & in_c[:, None, :]).reshape(len(s), WINDOW_CELLS)
        if not (w[ident][outside[ident]] == 1).all():
            raise CheckFailed(f"{split}: an out-of-map window cell is 0")
        frames.append(s)
    states = pd.concat(frames, ignore_index=True)
    eps = []
    for split in SPLITS:
        e = episodes[split].copy()
        e["reachable"] = e.reachable.astype(str).str.lower() == "true"
        e["group"] = split if split != "test_ood" else np.where(e.grid_size == 100, "ood_100", "ood_d40")
        eps.append(e)
    return states, pd.concat(eps, ignore_index=True)


# --------------------------------------------------------------------------- analyses


def analyse_size(ep: pd.DataFrame, st: pd.DataFrame, summary: dict) -> None:
    rows = []
    for split, e in ep.groupby("split", sort=False):
        k, n = int(e.reachable.sum()), len(e)
        lo, hi = wilson(k, n)
        rows.append({"split": split, "maps": n, "failed": int((e.generation_status != "ok").sum()),
                     "reachable": k, "unreachable": n - k, "reachable_rate": k / n, "reachable_ci_low": lo,
                     "reachable_ci_high": hi, "states": int(e.states.sum()),
                     "samples": int((st.split == split).sum())})
    by_split = pd.DataFrame(rows)
    write_csv(by_split, "episodes_by_split.csv")

    rows = []
    for (grp, gsz, dens), e in ep.groupby(["group", "grid_size", "obstacle_density"], sort=False):
        k, n = int(e.reachable.sum()), len(e)
        lo, hi = wilson(k, n)
        r = {"group": grp, "split": e.split.iloc[0], "grid_size": gsz, "obstacle_density": dens, "maps": n,
             "reachable": k, "unreachable": n - k, "reachable_rate": k / n, "reachable_ci_low": lo,
             "reachable_ci_high": hi, "states": int(e.states.sum())}
        r.update(quantile_row(e.states[e.reachable], "states_per_reachable_episode_"))
        rows.append(r)
    by_cond = pd.DataFrame(rows).sort_values(["split", "grid_size", "obstacle_density"], kind="stable")
    write_csv(by_cond, "episodes_by_condition.csv")

    rows = []
    for grp in GROUPS:
        e = ep[(ep.group == grp) & ep.reachable]
        r = {"group": grp}
        r.update(quantile_row(e.states, "states_"))
        rows.append(r)
    q = pd.DataFrame(rows)
    write_csv(q, "states_per_episode_by_group.csv")

    # Which conditions the state-level data is made of (long paths weigh more).
    comp = (st[st.raw].groupby(["group", "grid_size"]).size().rename("states").reset_index())
    comp["share_of_group_states"] = comp.states / comp.groupby("group").states.transform("sum")
    epc = ep.groupby(["group", "grid_size"]).size().rename("maps").reset_index()
    comp = comp.merge(epc, on=["group", "grid_size"])
    comp["share_of_group_maps"] = comp.maps / comp.groupby("group").maps.transform("sum")
    write_csv(comp, "state_share_by_grid_size.csv")

    summary["size"] = {
        "by_split": by_split.set_index("split").to_dict(orient="index"),
        "by_condition": {f"{r.group}|{r.grid_size}|{r.obstacle_density}": {
            "maps": r.maps, "reachable": r.reachable, "unreachable": r.unreachable,
            "reachable_rate": r.reachable_rate, "states": r.states,
            "states_median": r.states_per_reachable_episode_p50} for r in by_cond.itertuples()},
        "states_per_episode": q.set_index("group").to_dict(orient="index"),
        "state_share_by_grid_size": {f"{r.group}|{r.grid_size}": {"states": r.states,
                                                                  "share_states": r.share_of_group_states,
                                                                  "share_maps": r.share_of_group_maps}
                                     for r in comp.itertuples()},
        # test_ood pools two separate shifts; how much of its state-level data each one is.
        "test_ood_composition": {g: {"maps": int((ep.group == g).sum()),
                                     "reachable": int(((ep.group == g) & ep.reachable).sum()),
                                     "states": int(((st.group == g) & st.raw).sum()),
                                     "share_of_test_ood_states": float(((st.group == g) & st.raw).sum()
                                                                       / ((st.split == "test_ood") & st.raw).sum())}
                                 for g in ("ood_100", "ood_d40")},
        "unreachable_total": int((~ep.reachable).sum()),
        "maps_total": len(ep),
    }


def action_counts(df: pd.DataFrame) -> np.ndarray:
    return np.bincount(df.expert_action.to_numpy(), minlength=8)


def analyse_labels(st: pd.DataFrame, manifest: dict, chk: Checks, summary: dict) -> None:
    rows = []
    scopes = [("train", "augmented", st[st.split == "train"])]
    for grp in GROUPS:
        scopes.append((grp, "raw", st[(st.group == grp) & st.raw]))
    scopes.sort(key=lambda x: (GROUPS.index(x[0]), x[1] != "raw"))
    lab = {}
    for grp, scope, df in scopes:
        c = action_counts(df)
        n = int(c.sum())
        for a in range(8):
            rows.append({"group": grp, "scope": scope, "action": ACTION_NAMES[a], "diagonal": bool(IS_DIAGONAL[a]),
                         "count": int(c[a]), "share": c[a] / n})
        lab[f"{grp}|{scope}"] = {"samples": n, "counts": dict(zip(ACTION_NAMES, c.tolist())),
                                 "diagonal_share": c[IS_DIAGONAL].sum() / n,
                                 "orthogonal_share": c[~IS_DIAGONAL].sum() / n,
                                 # Spread inside each group: max/min class count.
                                 "orth_max_over_min": c[~IS_DIAGONAL].max() / c[~IS_DIAGONAL].min(),
                                 "diag_max_over_min": c[IS_DIAGONAL].max() / c[IS_DIAGONAL].min(),
                                 "majority_class_share": c.max() / n}
    by_split = pd.DataFrame(rows)
    write_csv(by_split, "expert_action_by_group.csv")

    rows = []
    for (grp, gsz, dens), df in st[st.raw].groupby(["group", "grid_size", "obstacle_density"], sort=False):
        c = action_counts(df)
        r = {"group": grp, "grid_size": gsz, "obstacle_density": dens, "states": int(c.sum())}
        r.update({a: int(v) for a, v in zip(ACTION_NAMES, c)})
        r["diagonal_share"] = c[IS_DIAGONAL].sum() / c.sum()
        rows.append(r)
    by_cond = pd.DataFrame(rows).sort_values(["group", "grid_size", "obstacle_density"], kind="stable")
    write_csv(by_cond, "expert_action_by_condition.csv")

    # Diagonal share by grid size and by density, pooled over the in-distribution splits (raw rows).
    ind = st[st.raw & st.group.isin(["train", "val", "test"])]
    diag_size = ind.groupby("grid_size").expert_diag.mean()
    diag_dens = ind.groupby("obstacle_density").expert_diag.mean()

    # D4 augmentation: every orthogonal action maps to each of the 4 orthogonal actions in exactly 2 of
    # the 8 symmetries (likewise for diagonals), so each augmented class count = 2 x raw group total.
    tr = st[st.split == "train"]
    raw_c = action_counts(tr[tr.raw])
    aug_c = action_counts(tr)
    exp_c = np.where(IS_DIAGONAL, 2 * raw_c[IS_DIAGONAL].sum(), 2 * raw_c[~IS_DIAGONAL].sum())
    aug = pd.DataFrame({"action": ACTION_NAMES, "diagonal": IS_DIAGONAL, "raw_count": raw_c,
                        "augmented_count": aug_c, "expected_2x_group_total": exp_c,
                        "raw_share": raw_c / raw_c.sum(), "augmented_share": aug_c / aug_c.sum()})
    write_csv(aug, "augmentation_balance.csv")
    chk("train augmented class counts == 2 x raw orthogonal/diagonal totals (D4 orbit identity)",
        bool((aug_c == exp_c).all()), int(aug_c.sum()))

    # Cross-check against the manifest balance report.
    for b in manifest["leakage"]["balance"]:
        grp_rows = st[st.split == b["split"]]
        df = grp_rows if b["scope"] == "augmented" else grp_rows[grp_rows.raw]
        c = action_counts(df)
        ok = (dict(zip(ACTION_NAMES, c.tolist())) == b["action_counts"] and len(df) == b["samples"]
              and abs(df.n_opt.mean() - b["mean_optimal_actions"]) < 1e-9
              and abs((df.n_opt >= 2).mean() - b["multi_optimal_share"]) < 1e-9
              and abs(df.n_valid.mean() - b["mean_valid_actions"]) < 1e-9
              and abs((df.n_valid == 8).mean() - b["all_valid_share"]) < 1e-9)
        chk(f"manifest balance {b['split']}/{b['scope']} == recomputed", ok, len(df))

    summary["labels"] = {
        "by_group": lab,
        "in_distribution_diag_share_by_grid_size": diag_size.to_dict(),
        "in_distribution_diag_share_by_density": diag_dens.to_dict(),
        "augmentation": {"raw_counts": dict(zip(ACTION_NAMES, raw_c.tolist())),
                         "augmented_counts": dict(zip(ACTION_NAMES, aug_c.tolist())),
                         "augmented_orthogonal_class_count": int(aug_c[0]),
                         "augmented_diagonal_class_count": int(aug_c[1])},
    }


def optimal_set_kind(mask: np.ndarray) -> np.ndarray:
    n_o = popcount8(mask & sum(1 << a for a in range(8) if not IS_DIAGONAL[a]))
    n_d = popcount8(mask & sum(1 << a for a in range(8) if IS_DIAGONAL[a]))
    return np.array([f"{o}orth+{d}diag" for o, d in zip(n_o, n_d)])


def analyse_ambiguity(st: pd.DataFrame, summary: dict) -> None:
    raw = st[st.raw]
    rows, summ, ci_rows = [], {}, []
    for grp in GROUPS:
        df = raw[raw.group == grp]
        vc = df.n_opt.value_counts().sort_index()
        for k, v in vc.items():
            rows.append({"group": grp, "n_optimal": int(k), "states": int(v), "share": v / len(df)})
        inv = 1.0 / df.n_opt
        summ[grp] = {
            "states": len(df),
            "mean_n_optimal": df.n_opt.mean(),
            "multi_optimal_share": (df.n_opt >= 2).mean(),
            # Expected agreement of a uniformly random optimal action with the expert label.
            "uniform_optimal_agreement": inv.mean(),
            "uniform_optimal_disagreement": 1 - inv.mean(),
            # An always-optimal policy has expert accuracy in [single_optimal_share, 1].
            "single_optimal_share": (df.n_opt == 1).mean(),
        }
    sizes = pd.DataFrame(rows)
    write_csv(sizes, "optimal_set_size_by_group.csv")
    write_csv(pd.DataFrame(summ).T.reset_index(names="group"), "optimal_set_summary_by_group.csv")

    # Multi-optimal share by density x distance-to-goal bin.
    raw = raw.assign(dist_bin=pd.cut(raw.octile_to_goal, DIST_BINS, right=False, labels=DIST_LABELS))
    rows = []
    for (grp, dens, b), df in raw.groupby(["group", "obstacle_density", "dist_bin"], sort=True, observed=True):
        rows.append({"group": grp, "obstacle_density": dens, "octile_bin": b, "states": len(df),
                     "multi_optimal_share": (df.n_opt >= 2).mean(), "mean_n_optimal": df.n_opt.mean(),
                     "uniform_optimal_disagreement": 1 - (1.0 / df.n_opt).mean()})
    dd = pd.DataFrame(rows)
    dd["group"] = pd.Categorical(dd.group, GROUPS, ordered=True)
    dd["octile_bin"] = pd.Categorical(dd.octile_bin, DIST_LABELS, ordered=True)
    dd = dd.sort_values(["group", "obstacle_density", "octile_bin"], kind="stable")
    write_csv(dd, "optimal_set_by_density_distance.csv")
    by_dens = raw.groupby(["group", "obstacle_density"]).n_opt.apply(lambda x: (x >= 2).mean())
    by_dist = raw.groupby(["group", "dist_bin"], observed=True).n_opt.apply(lambda x: (x >= 2).mean())

    # Which actions are tied, and how A*'s deterministic tie-break resolves them (raw rows only).
    amb = raw[raw.n_opt >= 2].copy()
    amb["kind"] = optimal_set_kind(amb.optimal_mask.to_numpy())
    opt = [int(m) for m in amb.optimal_mask.to_numpy()]
    lowest = np.array([(m & -m).bit_length() - 1 for m in opt])
    highest = np.array([m.bit_length() - 1 for m in opt])
    amb["expert_is_lowest_index"] = amb.expert_action.to_numpy() == lowest
    amb["expert_is_highest_index"] = amb.expert_action.to_numpy() == highest
    rows = []
    for (grp, kind), df in amb.groupby(["group", "kind"], sort=False):
        rows.append({"group": grp, "optimal_set": kind, "states": len(df),
                     "share_of_ambiguous": len(df) / int((amb.group == grp).sum()),
                     "expert_diagonal_share": df.expert_diag.mean()})
    kinds = pd.DataFrame(rows)
    kinds["group"] = pd.Categorical(kinds.group, GROUPS, ordered=True)
    kinds = kinds.sort_values(["group", "states"], ascending=[True, False], kind="stable")
    write_csv(kinds, "ambiguous_state_kinds.csv")
    tb = {}
    for grp in GROUPS:
        df = amb[amb.group == grp]
        mixed = df[df.kind == "1orth+1diag"]
        tb[grp] = {"ambiguous_states": len(df),
                   "expert_is_lowest_index_share": df.expert_is_lowest_index.mean(),
                   "expert_is_highest_index_share": df.expert_is_highest_index.mean(),
                   "one_orth_one_diag_share": len(mixed) / len(df),
                   "one_orth_one_diag_expert_diagonal_share": mixed.expert_diag.mean()}
    write_csv(pd.DataFrame(tb).T.reset_index(names="group"), "ambiguous_tiebreak_by_group.csv")

    summary["ambiguity"] = {
        "by_group": summ,
        "n_optimal_distribution": {f"{r.group}|{r.n_optimal}": r.share for r in sizes.itertuples()},
        "multi_optimal_share_by_density": {f"{g}|{d}": v for (g, d), v in by_dens.items()},
        "multi_optimal_share_by_distance": {f"{g}|{b}": v for (g, b), v in by_dist.items()},
        "tiebreak": tb,
        "kinds": {f"{r.group}|{r.optimal_set}": {"states": r.states, "share": r.share_of_ambiguous,
                                                 "expert_diag": r.expert_diagonal_share}
                  for r in kinds.itertuples()},
    }


def analyse_inputs(st: pd.DataFrame, summary: dict) -> None:
    raw = st[st.raw]
    rows = []
    for (grp, gsz, dens), df in raw.groupby(["group", "grid_size", "obstacle_density"], sort=False):
        r = {"group": grp, "grid_size": gsz, "obstacle_density": dens, "states": len(df),
             "occupancy_mean": df.occupancy.mean(), "occupancy_median": df.occupancy.median(),
             "occupancy_p10": df.occupancy.quantile(0.1), "occupancy_p90": df.occupancy.quantile(0.9),
             "occupancy_over_density": df.occupancy.mean() / dens,
             "out_of_map_share_mean": df.out_of_map_share.mean(),
             "states_with_out_of_map_cells": (df.out_of_map_cells > 0).mean(),
             "goal_in_window_share": df.goal_in_window.mean(),
             "dist_clipped_share": df.dist_clipped.mean(),
             "octile_to_goal_median": df.octile_to_goal.median(),
             "n_valid_mean": df.n_valid.mean(), "all_valid_share": (df.n_valid == 8).mean()}
        rows.append(r)
    cond = pd.DataFrame(rows).sort_values(["group", "grid_size", "obstacle_density"], kind="stable")
    write_csv(cond, "inputs_by_condition.csv")

    rows = []
    for grp in GROUPS:
        df = raw[raw.group == grp]
        r = {"group": grp, "states": len(df), "goal_in_window_share": df.goal_in_window.mean(),
             "dist_clipped_share": df.dist_clipped.mean(), "out_of_map_share_mean": df.out_of_map_share.mean(),
             "states_with_out_of_map_cells": (df.out_of_map_cells > 0).mean(),
             "occupancy_mean": df.occupancy.mean(), "n_valid_mean": df.n_valid.mean(),
             "all_valid_share": (df.n_valid == 8).mean(), "le4_valid_share": (df.n_valid <= 4).mean(),
             "single_valid_share": (df.n_valid == 1).mean()}
        r.update(quantile_row(df.octile_to_goal, "octile_to_goal_"))
        r.update({f"cost_to_go_p{int(q * 100)}": df.cost_to_go.quantile(q) for q in (0.5, 0.9)})
        rows.append(r)
    grp_tbl = pd.DataFrame(rows)
    write_csv(grp_tbl, "inputs_by_group.csv")

    by_size = raw.groupby("grid_size").agg(states=("out_of_map_share", "size"),
                                           out_of_map_share_mean=("out_of_map_share", "mean"),
                                           states_with_out_of_map_cells=("out_of_map_cells", lambda x: (x > 0).mean()))
    write_csv(by_size.reset_index(), "out_of_map_by_grid_size.csv")

    rows = []
    for grp in GROUPS:
        df = raw[raw.group == grp]
        vc = df.n_valid.value_counts().reindex(range(1, 9), fill_value=0)
        for k, v in vc.items():
            rows.append({"group": grp, "n_valid": int(k), "states": int(v), "share": v / len(df)})
    write_csv(pd.DataFrame(rows), "valid_actions_by_group.csv")

    summary["inputs"] = {
        "by_condition": {f"{r.group}|{r.grid_size}|{r.obstacle_density}": {
            "occupancy_mean": r.occupancy_mean, "occupancy_over_density": r.occupancy_over_density,
            "out_of_map_share_mean": r.out_of_map_share_mean, "goal_in_window_share": r.goal_in_window_share,
            "n_valid_mean": r.n_valid_mean} for r in cond.itertuples()},
        "by_group": grp_tbl.set_index("group").to_dict(orient="index"),
        "out_of_map_by_grid_size": by_size.to_dict(orient="index"),
    }


def analyse_shift(st: pd.DataFrame, ep: pd.DataFrame, summary: dict) -> None:
    raw = st[st.raw]
    tr = raw[raw.group == "train"]
    tr_ep = ep[(ep.group == "train") & ep.reachable]
    rows = []
    for grp in GROUPS[1:]:
        df = raw[raw.group == grp]
        e = ep[(ep.group == grp) & ep.reachable]
        for metric, a, b in [("occupancy", tr.occupancy, df.occupancy),
                             ("octile_to_goal", tr.octile_to_goal, df.octile_to_goal),
                             ("out_of_map_share", tr.out_of_map_share, df.out_of_map_share),
                             ("states_per_episode", tr_ep.states, e.states)]:
            rows.append({"group": grp, "metric": metric, "statistic": "ks_D", "value": ks_2samp(a, b).statistic,
                         "train_median": float(np.median(a)), "group_median": float(np.median(b))})
        for metric, col, cats in [("expert_action", "expert_action", range(8)), ("n_valid", "n_valid", range(1, 9)),
                                  ("n_optimal", "n_opt", range(1, 9))]:
            p = tr[col].value_counts().reindex(cats, fill_value=0).to_numpy()
            q = df[col].value_counts().reindex(cats, fill_value=0).to_numpy()
            rows.append({"group": grp, "metric": metric, "statistic": "tvd", "value": tvd(p, q),
                         "train_median": float(np.median(tr[col])), "group_median": float(np.median(df[col]))})
    shift = pd.DataFrame(rows)
    write_csv(shift, "shift_vs_train.csv")

    # Per-group shares with episode-cluster bootstrap CIs.
    rows = []
    metrics = {
        "diagonal_share": lambda d: d.expert_diag.astype(float),
        "multi_optimal_share": lambda d: (d.n_opt >= 2).astype(float),
        "uniform_optimal_disagreement": lambda d: 1 - 1.0 / d.n_opt,
        "goal_in_window_share": lambda d: d.goal_in_window.astype(float),
        "dist_clipped_share": lambda d: d.dist_clipped.astype(float),
        "all_valid_share": lambda d: (d.n_valid == 8).astype(float),
        "occupancy_mean": lambda d: d.occupancy,
    }
    for grp in GROUPS:
        df = raw[raw.group == grp]
        codes, _ = pd.factorize(df.map_id)
        den = np.bincount(codes).astype(float)
        for name, fn in metrics.items():
            num = np.bincount(codes, weights=fn(df).to_numpy())
            lo, hi = cluster_ratio_ci(num, den)
            rows.append({"group": grp, "metric": name, "value": num.sum() / den.sum(), "ci_low": lo, "ci_high": hi,
                         "states": len(df), "episodes": len(den)})
    ci = pd.DataFrame(rows)
    write_csv(ci, "key_shares_ci.csv")
    summary["shift"] = {
        "vs_train": {f"{r.group}|{r.metric}": {"stat": r.statistic, "value": r.value, "train_median": r.train_median,
                                              "group_median": r.group_median} for r in shift.itertuples()},
        "key_shares_ci": {f"{r.group}|{r.metric}": {"value": r.value, "ci_low": r.ci_low, "ci_high": r.ci_high}
                          for r in ci.itertuples()},
    }


def analyse_leakage(manifest: dict, st: pd.DataFrame, samples_by_split, windows, goals, chk: Checks,
                    summary: dict) -> None:
    lk = manifest["leakage"]
    mo = pd.DataFrame([{k: v for k, v in r.items() if k != "examples"} for r in lk["map_id_overlap"]])
    write_csv(mo, "leakage_map_id_overlap.csv")
    hm = pd.DataFrame(lk["hamming"])
    hm["cells"] = hm.grid_size**2
    hm["min_distance_share_of_cells"] = hm.min_distance / hm.cells
    hm["min_distance_any_symmetry_share_of_cells"] = hm.min_distance_any_symmetry / hm.cells
    write_csv(hm, "leakage_hamming.csv")

    # Recompute exact (window, goal) byte overlap of each evaluation split with all train rows.
    def rows_bytes(split):
        w = windows[split]
        g = np.ascontiguousarray(goals[split]).view(np.uint8).reshape(len(w), GOAL_FEATURES * 4)
        return np.ascontiguousarray(np.concatenate([w, g], axis=1))

    tb = rows_bytes("train")
    train_keys = [r.tobytes() for r in tb]
    train_set = set(train_keys)
    tr = st[st.split == "train"].reset_index(drop=True)
    labels: dict[bytes, set] = {}
    for key, a in zip(train_keys, tr.expert_action.to_numpy()):
        labels.setdefault(key, set()).add(int(a))
    dup_keys = [k for k, v in pd.Series(train_keys).value_counts().items() if v > 1]
    conflicting = sum(1 for k in dup_keys if len(labels[k]) > 1)
    chk("train unique observations == manifest.train_unique_observations",
        len(train_set) == lk["train_unique_observations"], len(train_keys), f"{len(train_set)}")
    rows = []
    for split in ["val", "test", "test_ood"]:
        keys = [r.tobytes() for r in rows_bytes(split)]
        n_in = sum(k in train_set for k in keys)
        acts = samples_by_split[split].expert_action.to_numpy()
        # Same input in train: does every train copy carry this row's expert label?
        same_label = sum(1 for k, a in zip(keys, acts) if k in train_set and labels[k] == {int(a)})
        m = next(x for x in lk["sample_overlap"] if x["split"] == split)
        rows.append({"split": split, "samples": len(keys), "in_train_recomputed": n_in, "share": n_in / len(keys),
                     "in_train_manifest": m["in_train"], "in_train_same_label": same_label})
        chk(f"{split}: observation overlap with train == manifest", n_in == m["in_train"] and len(keys) == m["samples"],
            len(keys), f"{n_in}")
    ov = pd.DataFrame(rows)
    write_csv(ov, "leakage_observation_overlap.csv")
    summary["leakage"] = {
        "map_id_overlap_total": int(mo.shared.sum()),
        "map_id_pairs_checked": len(mo),
        "hamming_cross_split_min_by_grid": {
            str(g): {"min_distance": int(d.min_distance.min()), "min_any_symmetry": int(d.min_distance_any_symmetry.min())}
            for g, d in hm[hm.a != hm.b].groupby("grid_size")},
        "hamming_near_duplicate_pairs": int(hm.pairs_within_near_duplicate.sum()
                                            + hm.pairs_within_near_duplicate_any_symmetry.sum()),
        "train_rows": len(train_keys),
        "train_unique_observations": len(train_set),
        "train_duplicate_observation_groups": len(dup_keys),
        "train_duplicate_groups_with_conflicting_labels": conflicting,
        "observation_overlap": ov.set_index("split").to_dict(orient="index"),
    }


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


def legend(ax, **kw):
    return ax.legend(frameon=False, fontsize=8, labelcolor=INK_2, **kw)


def ecdf(ax, x, **kw):
    x = np.sort(np.asarray(x, dtype=float))
    ax.step(x, np.arange(1, len(x) + 1) / len(x), where="post", linewidth=1.6, **kw)


def fig_path_length(ep: pd.DataFrame) -> None:
    fig, axes = new_fig(2, 1, w=10, h=4.0)
    ax = axes[0]
    for grp in GROUPS:
        e = ep[(ep.group == grp) & ep.reachable]
        ecdf(ax, e.states, color=GROUP_COLOR[grp], label=f"{GROUP_LABEL[grp]} (n={len(e)})")
    ax.set_xscale("log")
    ax.set_xlabel("states per reachable episode (expert path cells - 1, log)")
    ax.set_ylabel("cumulative share of episodes")
    ax.set_title("Expert path length", fontsize=10, loc="left")
    legend(ax, loc="upper left")
    ax = axes[1]
    conds = ep.groupby(["group", "grid_size", "obstacle_density"], sort=False).agg(
        maps=("reachable", "size"), unreach=("reachable", lambda x: int((~x).sum()))).reset_index()
    conds["group"] = pd.Categorical(conds.group, GROUPS, ordered=True)
    conds = conds.sort_values(["group", "grid_size", "obstacle_density"])
    y = np.arange(len(conds))
    ax.barh(y, conds.unreach / conds.maps, color=[GROUP_COLOR[g] for g in conds.group], height=0.7)
    split_of = {"ood_100": "test_ood", "ood_d40": "test_ood"}
    ax.set_yticks(y, [f"{split_of.get(g, g)}  {s}x{s}  {d:.0%}" for g, s, d in
                      zip(conds.group, conds.grid_size, conds.obstacle_density)], fontsize=7.5)
    ax.invert_yaxis()
    for yi, (u, m) in enumerate(zip(conds.unreach, conds.maps)):
        ax.text(u / m, yi, f" {u}/{m}", va="center", fontsize=7, color=INK_2)
    ax.set_xlabel("unreachable maps (share of maps in condition)")
    ax.set_title("Unreachable maps per condition (kept, 0 states)", fontsize=10, loc="left")
    ax.set_xlim(0, max(0.05, (conds.unreach / conds.maps).max() * 1.3))
    save_fig(fig, "01_path_length_and_reachability.png")


def fig_actions(st: pd.DataFrame) -> None:
    fig, ax = new_fig(w=9, h=4.0)
    series = [(f"{GROUP_LABEL[g]} (raw)", GROUP_COLOR[g], st[(st.group == g) & st.raw]) for g in GROUPS]
    series.insert(1, ("train (augmented x8)", TRAIN_AUG_COLOR, st[st.split == "train"]))
    width = 0.8 / len(series)
    x = np.arange(8)
    for i, (lab, color, df) in enumerate(series):
        c = action_counts(df)
        ax.bar(x - 0.4 + width * (i + 0.5), c / c.sum(), width=width, color=color, label=lab)
    ax.set_xticks(x, ACTION_NAMES)
    ax.set_xlabel("expert action (class id order; SE, SW, NW, NE are diagonal)")
    ax.set_ylabel("share of samples")
    ax.set_title("Expert action distribution", fontsize=10, loc="left")
    legend(ax, ncols=3, loc="upper center", bbox_to_anchor=(0.5, -0.18))
    save_fig(fig, "02_expert_action_distribution.png")


def fig_ambiguity(st: pd.DataFrame) -> None:
    raw = st[st.raw].assign(dist_bin=lambda d: pd.cut(d.octile_to_goal, DIST_BINS, right=False, labels=DIST_LABELS))
    fig, axes = new_fig(2, 1, w=10, h=4.0)
    ax = axes[0]
    ind = raw[raw.group.isin(["train", "val", "test"])]
    for dens, df in ind.groupby("obstacle_density"):
        s = df.groupby("dist_bin", observed=True).n_opt.apply(lambda x: (x >= 2).mean())
        ax.plot(range(len(s)), s.values, marker="o", ms=4, color=DENSITY_COLOR[dens], label=f"{dens:.0%}")
        ax.set_xticks(range(len(s)), s.index.astype(str))
    ax.set_xlabel("octile distance to goal (cells)")
    ax.set_ylabel("share of states with >= 2 optimal actions")
    ax.set_title("Ambiguity vs distance (train+val+test, raw)", fontsize=10, loc="left")
    legend(ax, title="density", title_fontsize=8)
    ax = axes[1]
    bottoms = np.zeros(len(GROUPS))
    ks = [1, 2, 3]
    shades = ["#2a78d6", "#86b6ef", "#c3c2b7"]
    for k, color in zip(ks, shades):
        vals = []
        for grp in GROUPS:
            df = raw[raw.group == grp]
            vals.append(((df.n_opt == k) if k < 3 else (df.n_opt >= 3)).mean())
        vals = np.array(vals)
        ax.bar(range(len(GROUPS)), vals, bottom=bottoms, color=color, label=f"{k}" if k < 3 else ">= 3", width=0.6)
        bottoms += vals
    ax.set_xticks(range(len(GROUPS)), [GROUP_LABEL[g].replace(" ", "\n") for g in GROUPS], fontsize=8)
    ax.set_ylabel("share of states (raw)")
    ax.set_title("Size of the optimal action set", fontsize=10, loc="left")
    ax.set_xlim(-0.5, len(GROUPS) + 0.6)
    legend(ax, title="optimal\nactions", title_fontsize=8, loc="center right")
    save_fig(fig, "03_optimal_set_ambiguity.png")


def fig_occupancy(st: pd.DataFrame) -> None:
    raw = st[st.raw]
    fig, axes = new_fig(2, 1, w=10, h=4.0)
    ax = axes[0]
    pos = 0
    ticks, labels = [], []
    for dens in sorted(raw.obstacle_density.unique()):
        grps = [g for g in GROUPS if ((raw.group == g) & (raw.obstacle_density == dens)).any()]
        for i, g in enumerate(grps):
            df = raw[(raw.group == g) & (raw.obstacle_density == dens)]
            bp = ax.boxplot(df.occupancy, positions=[pos + i * 0.8], widths=0.6, showfliers=False,
                            patch_artist=True, medianprops={"color": INK, "linewidth": 1.2},
                            whiskerprops={"color": MUTED}, capprops={"color": MUTED})
            bp["boxes"][0].set(facecolor=GROUP_COLOR[g], edgecolor=MUTED)
        centre = pos + (len(grps) - 1) * 0.4
        ax.hlines(dens, pos - 0.4, pos + (len(grps) - 1) * 0.8 + 0.4, color=INK, linestyle="--", linewidth=1)
        ticks.append(centre)
        labels.append(f"{dens:.0%}")
        pos += len(grps) * 0.8 + 1.0
    ax.set_xticks(ticks, labels)
    ax.set_xlabel("map obstacle density (dashed line = nominal density)")
    ax.set_ylabel("obstacle share of in-map window cells")
    ax.set_title("Window occupancy on expert-path states", fontsize=10, loc="left")
    handles = [plt.Rectangle((0, 0), 1, 1, color=GROUP_COLOR[g]) for g in GROUPS]
    ax.legend(handles, [GROUP_LABEL[g] for g in GROUPS], frameon=False, fontsize=7.5, labelcolor=INK_2,
              loc="upper left")
    ax = axes[1]
    for gsz in sorted(raw.grid_size.unique()):
        ecdf(ax, raw[raw.grid_size == gsz].out_of_map_share, color=SIZE_COLOR[gsz], label=f"{gsz}x{gsz}")
    ax.set_xlabel("out-of-map share of window cells")
    ax.set_ylabel("cumulative share of states")
    ax.set_title("Map-edge cells in the window (all splits, raw)", fontsize=10, loc="left")
    legend(ax, title="grid", title_fontsize=8, loc="lower right")
    save_fig(fig, "04_window_occupancy_and_edges.png")


def fig_goal_distance(st: pd.DataFrame) -> None:
    raw = st[st.raw]
    fig, ax = new_fig(w=7.5, h=4.2)
    for grp in GROUPS:
        ecdf(ax, raw[raw.group == grp].octile_to_goal, color=GROUP_COLOR[grp], label=GROUP_LABEL[grp])
    ax.axvline(GOAL_DISTANCE_CLIP, color=INK_2, linestyle="--", linewidth=1)
    ax.text(GOAL_DISTANCE_CLIP * 1.03, 0.05, "distance feature\nclips at 32", fontsize=7.5, color=INK_2)
    ax.set_xscale("log")
    ax.set_xlabel("octile distance from state to goal (cells, log)")
    ax.set_ylabel("cumulative share of states")
    ax.set_title("Distance to goal per state", fontsize=10, loc="left")
    legend(ax, loc="upper left")
    save_fig(fig, "05_goal_distance.png")


def fig_valid(st: pd.DataFrame) -> None:
    raw = st[st.raw]
    fig, ax = new_fig(w=8, h=4.0)
    width = 0.8 / len(GROUPS)
    x = np.arange(1, 9)
    for i, grp in enumerate(GROUPS):
        df = raw[raw.group == grp]
        share = df.n_valid.value_counts().reindex(x, fill_value=0) / len(df)
        ax.bar(x - 0.4 + width * (i + 0.5), share.values, width=width, color=GROUP_COLOR[grp], label=GROUP_LABEL[grp])
    ax.set_xticks(x)
    ax.set_xlabel("number of legal actions from the state (of 8)")
    ax.set_ylabel("share of states (raw)")
    ax.set_title("Action-mask strength", fontsize=10, loc="left")
    legend(ax, loc="upper left")
    save_fig(fig, "06_valid_actions.png")


# --------------------------------------------------------------------------- main


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--data", type=Path, default=DEFAULT_DATA)
    args = ap.parse_args()
    data_dir = args.data if args.data.is_absolute() else ROOT / args.data
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    FIGURES_DIR.mkdir(parents=True, exist_ok=True)
    plt.rcParams.update({"font.family": "DejaVu Sans", "svg.hashsalt": "ml-v1"})

    manifest, chk, hashes, samples, episodes, windows, goals = load_and_check(data_dir)
    write_csv(hashes, "file_hashes.csv")
    run_checks(manifest, chk, samples, episodes, windows, goals)
    st, ep = build_states(samples, episodes, windows, goals)

    summary: dict = {
        "dataset_id": manifest["dataset_id"],
        "feature_version": manifest["feature_version"],
        "ml_schema_version": manifest["ml_schema_version"],
        "generator_commit": manifest["environment"]["git_commit"],
        "generator_git_dirty": manifest["environment"]["git_dirty"],
        "split_configs": manifest["split_configs"],
        "bootstrap": {"seed": BOOTSTRAP_SEED, "resamples": BOOTSTRAP_RESAMPLES, "unit": "episode (map)"},
    }
    # Exclusion rules quoted in the doc, with counts.
    summary["exclusions"] = {
        "unreachable_episodes_excluded_from_path_length": {
            g: int(((ep.group == g) & ~ep.reachable).sum()) for g in GROUPS},
        "train_augmented_rows_excluded_from_state_stats": int(((st.split == "train") & ~st.raw).sum()),
        "failed_maps": int((ep.generation_status != "ok").sum()),
    }
    analyse_size(ep, st, summary)
    analyse_labels(st, manifest, chk, summary)
    analyse_ambiguity(st, summary)
    analyse_inputs(st, summary)
    analyse_shift(st, ep, summary)
    analyse_leakage(manifest, st, samples, windows, goals, chk, summary)

    checks = chk.frame()
    write_csv(checks, "integrity_checks.csv")
    summary["integrity"] = {"checks": len(checks), "passed": int(checks.passed.sum())}
    if not checks.passed.all():
        print(checks[~checks.passed].to_string(), file=sys.stderr)
        raise CheckFailed(f"{int((~checks.passed).sum())} integrity check(s) failed")

    fig_path_length(ep)
    fig_actions(st)
    fig_ambiguity(st)
    fig_occupancy(st)
    fig_goal_distance(st)
    fig_valid(st)

    (RESULTS_DIR / "summary.json").write_text(json.dumps(r6(summary), indent=2, ensure_ascii=False) + "\n",
                                              encoding="utf-8", newline="\n")
    print(f"integrity: {summary['integrity']['passed']}/{summary['integrity']['checks']} checks passed")
    for grp in GROUPS:
        a = summary["ambiguity"]["by_group"][grp]
        print(f"{grp:8s} states={a['states']:6d} multi_optimal={a['multi_optimal_share']:.4f} "
              f"uniform_disagreement={a['uniform_optimal_disagreement']:.4f}")
    print(f"wrote {RESULTS_DIR.relative_to(ROOT)} and {FIGURES_DIR.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except CheckFailed as exc:
        print(f"INTEGRITY CHECK FAILED: {exc}", file=sys.stderr)
        sys.exit(1)
