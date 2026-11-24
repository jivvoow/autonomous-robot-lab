"""Navigation benchmark analysis (Phase 7).

Reads one benchmark dataset produced by `npm run bench` and writes every
statistic quoted in docs/BENCHMARK_RESULTS.md:

    analysis/results/*.csv      tidy tables
    analysis/results/summary.json  headline numbers
    analysis/figures/*.png      charts

Run from the repository root:

    analysis/.venv/Scripts/python analysis/analyze_benchmark.py \
        [--data data/benchmarks/bench-full-s20261124]

The script is deterministic (fixed bootstrap seed, no timestamps in outputs)
and fails loudly if any data-quality check does not pass.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
from matplotlib.ticker import FuncFormatter  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
RESULTS_DIR = ROOT / "analysis" / "results"
FIGURES_DIR = ROOT / "analysis" / "figures"
DEFAULT_DATA = ROOT / "data" / "benchmarks" / "bench-full-s20261124"

BOOTSTRAP_SEED = 20261124
BOOTSTRAP_RESAMPLES = 5000
CI_LEVEL = 0.95
Z_95 = 1.959963984540054
# Costs are sums of 1 and sqrt(2); equality checks need a float tolerance.
COST_TOL = 1e-9
# Optimality gaps below this are float noise (observed minimum is about -3e-16).
GAP_TOL = 1e-9
ROBOT_MAX_SPEED_MPS = 1.2  # ROBOT_LIMITS in src/simulation/motion.ts
SPEED_TOL = 1e-6
# A batch slower than this multiple of its own median is counted as a spike (GC, OS preemption).
OUTLIER_FACTOR = 10

ALGO_ORDER = ["astar", "dijkstra", "weighted-astar-w1.5", "weighted-astar-w2", "weighted-astar-w3"]
ALGO_LABEL = {
    "astar": "A*",
    "dijkstra": "Dijkstra",
    "weighted-astar-w1.5": "WA* w=1.5",
    "weighted-astar-w2": "WA* w=2",
    "weighted-astar-w3": "WA* w=3",
}
WEIGHTED = {"weighted-astar-w1.5": 1.5, "weighted-astar-w2": 2.0, "weighted-astar-w3": 3.0}

# Reference categorical palette (dataviz skill), fixed per algorithm in every chart.
ALGO_COLOR = {
    "astar": "#2a78d6",
    "dijkstra": "#eb6834",
    "weighted-astar-w1.5": "#1baf7a",
    "weighted-astar-w2": "#eda100",
    "weighted-astar-w3": "#e87ba4",
}
ALGO_MARKER = {"astar": "o", "dijkstra": "s", "weighted-astar-w1.5": "^", "weighted-astar-w2": "D", "weighted-astar-w3": "v"}
# Grid size is ordinal: one-hue (blue) ramp, light -> dark, plus marker shape.
SIZE_COLOR = {20: "#86b6ef", 50: "#2a78d6", 100: "#104281"}
SIZE_MARKER = {20: "o", 50: "s", 100: "^"}
SURFACE = "#fcfcfb"
INK = "#0b0b0b"
INK_2 = "#52514e"
MUTED = "#898781"
GRID = "#e1e0d9"
AXIS = "#c3c2b7"


def _plain(v, _pos=None):
    return f"{v:g}"


def _plain_minor(v, _pos=None):
    # Label only the 2x, 3x and 5x minor ticks so log axes stay readable.
    mant = v / 10 ** np.floor(np.log10(v))
    return f"{v:g}" if any(abs(mant - m) < 1e-6 for m in (2, 3, 5)) else ""


PLAIN = FuncFormatter(_plain)
PLAIN_MINOR = FuncFormatter(_plain_minor)


# --------------------------------------------------------------------------- utils


class CheckFailed(RuntimeError):
    pass


def wilson(k: int, n: int) -> tuple[float, float]:
    if n == 0:
        return (float("nan"), float("nan"))
    p = k / n
    denom = 1 + Z_95**2 / n
    centre = (p + Z_95**2 / (2 * n)) / denom
    half = Z_95 * np.sqrt(p * (1 - p) / n + Z_95**2 / (4 * n**2)) / denom
    return (max(0.0, centre - half), min(1.0, centre + half))


def boot_ci(values, stat=np.median) -> tuple[float, float]:
    """Percentile bootstrap CI. A fresh RNG per call keeps results order-independent."""
    x = np.asarray(values, dtype=float)
    if len(x) < 2:
        return (float("nan"), float("nan"))
    rng = np.random.default_rng(BOOTSTRAP_SEED)
    idx = rng.integers(0, len(x), size=(BOOTSTRAP_RESAMPLES, len(x)))
    stats = stat(x[idx], axis=1)
    a = (1 - CI_LEVEL) / 2
    return (float(np.quantile(stats, a)), float(np.quantile(stats, 1 - a)))


def describe_ratio(x, prefix: str) -> dict:
    x = np.asarray(x, dtype=float)
    lo, hi = boot_ci(x)
    return {
        f"{prefix}_median": float(np.median(x)),
        f"{prefix}_ci_low": lo,
        f"{prefix}_ci_high": hi,
        f"{prefix}_p10": float(np.quantile(x, 0.1)),
        f"{prefix}_p90": float(np.quantile(x, 0.9)),
        f"{prefix}_min": float(x.min()),
        f"{prefix}_max": float(x.max()),
    }


def r6(x):
    """Round floats for summary.json so it stays readable (CSV keep full precision)."""
    if isinstance(x, dict):
        return {k: r6(v) for k, v in x.items()}
    if isinstance(x, list):
        return [r6(v) for v in x]
    if isinstance(x, (float, np.floating)):
        return float(f"{float(x):.6g}")
    if isinstance(x, np.integer):
        return int(x)
    if isinstance(x, np.bool_):
        return bool(x)
    return x


def write_csv(df: pd.DataFrame, name: str) -> None:
    df.to_csv(RESULTS_DIR / name, index=False, lineterminator="\n", float_format="%.10g")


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


def save_fig(fig, name: str, rect=(0, 0, 1, 1)) -> None:
    fig.tight_layout(rect=rect)
    fig.savefig(FIGURES_DIR / name, dpi=150, facecolor=SURFACE, metadata={"Software": None})
    plt.close(fig)


def legend(ax, **kw):
    leg = ax.legend(frameon=False, fontsize=8.5, labelcolor=INK_2, **kw)
    return leg


# --------------------------------------------------------------------------- load


def load(data_dir: Path):
    exp = json.loads((data_dir / "experiment.json").read_text(encoding="utf-8"))
    maps = pd.read_csv(data_dir / "maps.csv", dtype={"map_id": str})
    planning = pd.read_csv(data_dir / "planning.csv", dtype={"map_id": str, "error_message": str})
    timings = pd.read_csv(data_dir / "timings.csv", dtype={"map_id": str})
    drives = pd.read_csv(data_dir / "drives.csv", dtype={"map_id": str, "error_message": str})
    return exp, maps, planning, timings, drives


# --------------------------------------------------------------------------- checks


def run_checks(exp, maps, planning, timings, drives) -> tuple[pd.DataFrame, pd.DataFrame]:
    rows = []

    def check(name: str, ok: bool, n: int, detail: str = "") -> None:
        rows.append({"check": name, "passed": bool(ok), "n_checked": int(n), "detail": detail})

    c = exp["counts"]
    cfg = exp["config"]
    n_conditions = len(cfg["grid_sizes"]) * len(cfg["obstacle_densities"])
    n_algos = len(cfg["algorithms"])
    check("maps.csv rows == counts.maps", len(maps) == c["maps"], len(maps), f"{len(maps)} vs {c['maps']}")
    check(
        "counts.maps == sizes x densities x maps_per_condition",
        c["maps"] == n_conditions * cfg["maps_per_condition"],
        c["maps"],
    )
    check("planning.csv rows == counts.planning_results", len(planning) == c["planning_results"], len(planning),
          f"{len(planning)} vs {c['planning_results']}")
    check("timings.csv rows == counts.timing_samples", len(timings) == c["timing_samples"], len(timings),
          f"{len(timings)} vs {c['timing_samples']}")
    check("drives.csv rows == counts.drives", len(drives) == c["drives"], len(drives), f"{len(drives)} vs {c['drives']}")
    check("counts.maps_failed == 0 and all generation_status == ok",
          c["maps_failed"] == 0 and (maps.generation_status == "ok").all(), len(maps))
    check("40 maps per (size, density) condition",
          (maps.groupby(["grid_width", "obstacle_density"]).size() == cfg["maps_per_condition"]).all()
          and maps.groupby(["grid_width", "obstacle_density"]).ngroups == n_conditions, len(maps))
    check("random_seed unique per map", maps.random_seed.is_unique, len(maps))
    check("experiment_id consistent in all files",
          all((df.experiment_id == cfg["experiment_id"]).all() for df in (maps, planning, timings, drives)),
          len(maps) + len(planning) + len(timings) + len(drives))
    cells = maps.grid_width * maps.grid_height
    check("obstacle_count == round(density x cells) and actual_density == count / cells",
          ((maps.obstacle_count == np.round(maps.obstacle_density * cells)).all()
           and np.allclose(maps.actual_density, maps.obstacle_count / cells)), len(maps))
    check("start != goal", ((maps.start_col != maps.goal_col) | (maps.start_row != maps.goal_row)).all(), len(maps))

    # planning
    bad_term = planning[~planning.termination_reason.isin(["found", "no_path"])]
    check("no termination_reason error / invalid_input", len(bad_term) == 0 and c["planning_errors"] == 0,
          len(planning), f"{len(bad_term)} rows")
    check("error_message empty in planning", planning.error_message.isna().all(), len(planning))
    per_map = planning.groupby("random_seed").algorithm_key.apply(lambda s: sorted(s) == sorted(ALGO_ORDER))
    check("every map has exactly one row per algorithm (5)", per_map.all() and len(per_map) == len(maps)
          and n_algos == len(ALGO_ORDER), len(per_map))
    j = planning.merge(maps[["random_seed", "map_id", "grid_width", "obstacle_density", "reachable",
                             "start_goal_octile", "cell_size_m"]],
                       on="random_seed", suffixes=("", "_map"), how="left", validate="many_to_one")
    check("planning joins to maps by random_seed (map_id/size/density agree)",
          j.map_id_map.notna().all() and (j.map_id == j.map_id_map).all()
          and (j.grid_width == j.grid_width_map).all() and (j.obstacle_density == j.obstacle_density_map).all(),
          len(j))
    reach = j[j.reachable]
    unreach = j[~j.reachable]
    check("reachable maps: all algorithms found a path", (reach.termination_reason == "found").all()
          and reach.path_found.all(), len(reach))
    check("unreachable maps: all algorithms returned no_path", (unreach.termination_reason == "no_path").all()
          and (~unreach.path_found).all(), len(unreach))
    check("path_cost >= start_goal_octile (octile is a lower bound)",
          (reach.path_cost >= reach.start_goal_octile - COST_TOL).all(), len(reach))
    check("path_length_m == path_cost x cell_size_m",
          np.allclose(reach.path_length_m, reach.path_cost * reach.cell_size_m, rtol=1e-12, atol=1e-9), len(reach))
    check("reference_cost == Dijkstra cost of the same map", _ref_ok(reach), len(reach))
    astar = reach[reach.algorithm_key == "astar"].set_index("random_seed")
    dij = reach[reach.algorithm_key == "dijkstra"].set_index("random_seed")
    check("A* cost == Dijkstra cost on every reachable map (gap 0)",
          np.allclose(astar.path_cost, dij.path_cost.loc[astar.index], rtol=0, atol=COST_TOL), len(astar))
    check("no reference_cost == 0 among found rows (no gap exclusions needed)",
          (reach.reference_cost > 0).all(), len(reach))
    check("optimality_gap >= -GAP_TOL", (reach.optimality_gap >= -GAP_TOL).all(), len(reach),
          f"min {reach.optimality_gap.min():.3g}")
    wa = reach[reach.algorithm_key.isin(WEIGHTED)]
    bound = wa.algorithm_key.map(WEIGHTED) * wa.reference_cost
    check("weighted A* cost <= w x optimal (theoretical bound)", (wa.path_cost <= bound + COST_TOL).all(), len(wa))
    check("gap fields null when no path", unreach.optimality_gap.isna().all() and unreach.path_cost.isna().all(),
          len(unreach))

    # timings
    check("timing_repeats == config.timing_repeats for every row",
          (planning.timing_repeats == cfg["timing_repeats"]).all(), len(planning))
    tg = timings.groupby(["random_seed", "algorithm_key"])
    cnt = tg.size()
    check("timings.csv has timing_repeats rows per (map, algorithm)",
          (cnt == cfg["timing_repeats"]).all() and len(cnt) == len(planning), len(cnt))
    ti = timings.merge(planning[["random_seed", "algorithm_key", "timing_iterations"]],
                       on=["random_seed", "algorithm_key"], how="left")
    check("timings.iterations == planning.timing_iterations", (ti.iterations == ti.timing_iterations).all(),
          len(ti))
    check("timing_iterations within [1, max_batch_iterations]",
          planning.timing_iterations.between(1, cfg["max_batch_iterations"]).all(), len(planning))
    check("all time_ms_per_search finite and > 0",
          np.isfinite(timings.time_ms_per_search).all() and (timings.time_ms_per_search > 0).all(), len(timings))
    summ = pd.DataFrame({
        "med": tg.time_ms_per_search.median(), "mean": tg.time_ms_per_search.mean(),
        "min": tg.time_ms_per_search.min(), "p90": tg.time_ms_per_search.quantile(0.9),  # type-7, as runner
    }).reset_index().merge(planning, on=["random_seed", "algorithm_key"])
    ok = all(np.allclose(summ[a], summ[b], rtol=1e-9, atol=0) for a, b in [
        ("med", "planning_time_ms_median"), ("mean", "planning_time_ms_mean"),
        ("min", "planning_time_ms_min"), ("p90", "planning_time_ms_p90")])
    check("planning time summaries recompute from timings.csv raw values", ok, len(summ))

    # drives
    dr = parse_drives(drives, maps)
    check("drives: run_id (size, density idx, map idx) matches maps row; map_id/start/goal agree",
          dr.matched.all(), len(dr))
    check("drives: source auto, algorithm astar", (drives.source == "auto").all() and (drives.algorithm == "astar").all(),
          len(drives))
    check("drives: replan_count == 0 (static maps)", (drives.replan_count == 0).all(), len(drives))
    check("drives: paused_time_s == 0, samples not truncated, no error",
          (drives.paused_time_s == 0).all() and (~drives.samples_truncated).all()
          and (drives.end_reason != "error").all() and drives.error_message.isna().all(), len(drives))
    check("drives: arrived <=> reachable", ((dr.end_reason == "arrived") == dr.reachable).all()
          and (dr.arrival_success == dr.reachable).all(), len(dr))
    check("drives: end_reason no_path <=> unreachable", ((dr.end_reason == "no_path") == ~dr.reachable).all(), len(dr))
    a_len = astar.path_length_m
    arr = dr[dr.reachable].set_index("random_seed")
    check("drives: planned_path_length_m == A* path_length_m",
          np.allclose(arr.planned_path_length_m, a_len.loc[arr.index], rtol=1e-12, atol=1e-9), len(arr))
    check("drives: total_distance_m >= planned_path_length_m (arrived)",
          (arr.total_distance_m >= arr.planned_path_length_m - 1e-9).all(), len(arr))
    eff = arr.total_distance_m / arr.travel_time_s
    check("drives: mean speed <= 1.2 m/s", (eff <= ROBOT_MAX_SPEED_MPS + SPEED_TOL).all(), len(arr))
    nop = dr[~dr.reachable]
    check("drives: no_path runs have null plan, zero distance", nop.planned_path_length_m.isna().all()
          and (nop.total_distance_m == 0).all(), len(nop))

    checks = pd.DataFrame(rows)
    return checks, dr


def _ref_ok(reach: pd.DataFrame) -> bool:
    dcost = reach[reach.algorithm_key == "dijkstra"].set_index("random_seed").path_cost
    return bool(np.allclose(reach.reference_cost, dcost.loc[reach.random_seed].values, rtol=0, atol=COST_TOL))


def parse_drives(drives: pd.DataFrame, maps: pd.DataFrame) -> pd.DataFrame:
    """Match each drive to its map via the run_id encoding and verify by map_id + start/goal."""
    ids = drives.run_id.str.extract(r"-g(?P<size>\d+)-d(?P<dens_idx>\d+)-m(?P<map_idx>\d+)-(?P<run>\d+)$").astype(float)
    m = maps.copy()
    densities = sorted(m.obstacle_density.unique())
    m["dens_idx"] = m.obstacle_density.map({d: i for i, d in enumerate(densities)})
    # maps.csv rows are written in generation order (size, density, map index).
    m["map_idx"] = m.groupby(["grid_width", "obstacle_density"]).cumcount()
    d = pd.concat([drives, ids], axis=1).merge(
        m[["grid_width", "dens_idx", "map_idx", "random_seed", "map_id", "start_col", "start_row",
           "goal_col", "goal_row", "reachable", "obstacle_density"]].rename(columns={"grid_width": "size"}),
        on=["size", "dens_idx", "map_idx"], how="left", suffixes=("", "_map"))
    d["matched"] = (
        d.random_seed.notna() & (d.map_id == d.map_id_map) & (d.grid_width == d["size"])
        & (d.start_col == d.start_col_map) & (d.start_row == d.start_row_map)
        & (d.goal_col == d.goal_col_map) & (d.goal_row == d.goal_row_map) & (d.run == 1)
    )
    return d


# --------------------------------------------------------------------------- analyses


def reachability(maps: pd.DataFrame) -> pd.DataFrame:
    out = []
    for (size, dens), g in maps.groupby(["grid_width", "obstacle_density"]):
        k, n = int(g.reachable.sum()), len(g)
        lo, hi = wilson(k, n)
        out.append({"grid_size": size, "obstacle_density": dens, "n_maps": n, "n_reachable": k,
                    "reachable_rate": k / n, "wilson_low": lo, "wilson_high": hi, "ci_width": hi - lo})
    for dens, g in maps.groupby("obstacle_density"):
        k, n = int(g.reachable.sum()), len(g)
        lo, hi = wilson(k, n)
        out.append({"grid_size": "all", "obstacle_density": dens, "n_maps": n, "n_reachable": k,
                    "reachable_rate": k / n, "wilson_low": lo, "wilson_high": hi, "ci_width": hi - lo})
    return pd.DataFrame(out)


def wide(planning: pd.DataFrame, maps: pd.DataFrame) -> pd.DataFrame:
    """One row per map with per-algorithm metrics as columns."""
    cols = ["nodes_expanded", "nodes_generated", "planning_time_ms_median", "path_cost", "optimality_gap"]
    w = planning.pivot(index="random_seed", columns="algorithm_key", values=cols)
    w.columns = [f"{a}__{c}" for c, a in w.columns]
    return maps[["random_seed", "grid_width", "obstacle_density", "reachable"]].merge(
        w.reset_index(), on="random_seed", validate="one_to_one")


def paired_ratios(w: pd.DataFrame, num: str, den: str) -> pd.DataFrame:
    r = w[["random_seed", "grid_width", "obstacle_density", "reachable"]].copy()
    r["nodes_expanded_ratio"] = w[f"{num}__nodes_expanded"] / w[f"{den}__nodes_expanded"]
    r["nodes_generated_ratio"] = w[f"{num}__nodes_generated"] / w[f"{den}__nodes_generated"]
    r["time_median_ratio"] = w[f"{num}__planning_time_ms_median"] / w[f"{den}__planning_time_ms_median"]
    return r


def summarise_ratios(r: pd.DataFrame, by_levels) -> pd.DataFrame:
    out = []
    for level in by_levels:
        groups = [((), r)] if not level else r.groupby(list(level))
        for key, g in groups:
            key = key if isinstance(key, tuple) else (key,)
            row = {"grid_size": "all", "obstacle_density": "all"}
            for col, val in zip(level, key):
                row["grid_size" if col == "grid_width" else col] = val
            row["n_maps"] = len(g)
            for metric, prefix in [("nodes_expanded_ratio", "expanded"), ("nodes_generated_ratio", "generated"),
                                   ("time_median_ratio", "time")]:
                row.update(describe_ratio(g[metric], prefix))
            row["share_time_ratio_lt_1"] = float((g.time_median_ratio < 1).mean())
            out.append(row)
    return pd.DataFrame(out)


LEVELS = [(), ("grid_width",), ("obstacle_density",), ("grid_width", "obstacle_density")]


def weighted_tradeoff(w: pd.DataFrame) -> pd.DataFrame:
    reach = w[w.reachable]
    out = []
    for key, wt in WEIGHTED.items():
        for level in LEVELS:
            groups = [((), reach)] if not level else reach.groupby(list(level))
            for k, g in groups:
                k = k if isinstance(k, tuple) else (k,)
                row = {"algorithm_key": key, "weight": wt, "grid_size": "all", "obstacle_density": "all"}
                for col, val in zip(level, k):
                    row["grid_size" if col == "grid_width" else col] = val
                gap = g[f"{key}__optimality_gap"].clip(lower=0)  # float noise around 0 -> 0
                pos = int((gap > GAP_TOL).sum())
                lo, hi = wilson(pos, len(g))
                er = g[f"{key}__nodes_expanded"] / g["astar__nodes_expanded"]
                tr = g[f"{key}__planning_time_ms_median"] / g["astar__planning_time_ms_median"]
                row.update({"n_maps": len(g)})
                row.update(describe_ratio(er, "expanded_vs_astar"))
                row.update(describe_ratio(tr, "time_vs_astar"))
                row.update({
                    "share_expanded_more_than_astar": float((er > 1).mean()),
                    "n_gap_positive": pos, "share_gap_positive": pos / len(g),
                    "share_gap_positive_wilson_low": lo, "share_gap_positive_wilson_high": hi,
                    "gap_mean": float(gap.mean()), "gap_mean_ci_low": boot_ci(gap, np.mean)[0],
                    "gap_mean_ci_high": boot_ci(gap, np.mean)[1],
                    "gap_median": float(gap.median()), "gap_p90": float(gap.quantile(0.9)),
                    "gap_max": float(gap.max()), "theoretical_bound": wt - 1,
                    "gap_max_over_bound": float(gap.max() / (wt - 1)),
                })
                out.append(row)
    return pd.DataFrame(out)


def unreachable_comparison(w: pd.DataFrame) -> tuple[pd.DataFrame, dict]:
    u = w[~w.reachable]
    ref = u["dijkstra__nodes_expanded"]
    equal = {k: int((u[f"{k}__nodes_expanded"] == ref).sum()) for k in ALGO_ORDER}
    out = []
    for key in ALGO_ORDER:
        if key == "dijkstra":
            continue
        tr = u[f"{key}__planning_time_ms_median"] / u["dijkstra__planning_time_ms_median"]
        gr = u[f"{key}__nodes_generated"] / u["dijkstra__nodes_generated"]
        row = {"algorithm_key": key, "n_maps": len(u),
               "n_nodes_expanded_equal_dijkstra": equal[key],
               "n_nodes_generated_equal_dijkstra": int((u[f"{key}__nodes_generated"] == u["dijkstra__nodes_generated"]).sum())}
        row.update(describe_ratio(gr, "generated_vs_dijkstra"))
        row.update(describe_ratio(tr, "time_vs_dijkstra"))
        row["share_time_ratio_gt_1"] = float((tr > 1).mean())
        out.append(row)
    by_size = u.groupby("grid_width").size().to_dict()
    return pd.DataFrame(out), {"n_maps": len(u), "n_by_size": {int(k): int(v) for k, v in by_size.items()},
                               "n_nodes_expanded_equal_dijkstra": equal}


def timing_quality(timings: pd.DataFrame, planning: pd.DataFrame, cfg: dict):
    g = timings.groupby(["random_seed", "algorithm_key"]).time_ms_per_search
    v = pd.DataFrame({
        "median": g.median(), "q1": g.quantile(0.25), "q3": g.quantile(0.75),
        "mean": g.mean(), "std": g.std(ddof=1),
    }).reset_index()
    v["cv"] = v["std"] / v["mean"]
    v["iqr_over_median"] = (v.q3 - v.q1) / v["median"]
    v = v.merge(planning[["random_seed", "algorithm_key", "grid_width", "nodes_expanded", "timing_iterations"]],
                on=["random_seed", "algorithm_key"])
    v["us_per_expanded_node"] = v["median"] * 1000 / v.nodes_expanded

    rows = []
    for (key, size), gg in v.groupby(["algorithm_key", "grid_width"]):
        rows.append({
            "algorithm_key": key, "grid_size": size, "n_map_algorithm": len(gg),
            "cv_median": float(gg.cv.median()), "cv_p90": float(gg.cv.quantile(0.9)), "cv_max": float(gg.cv.max()),
            "iqr_over_median_median": float(gg.iqr_over_median.median()),
            "iqr_over_median_p90": float(gg.iqr_over_median.quantile(0.9)),
            "iterations_median": float(gg.timing_iterations.median()),
            "iterations_min": int(gg.timing_iterations.min()), "iterations_max": int(gg.timing_iterations.max()),
            "share_iterations_eq_1": float((gg.timing_iterations == 1).mean()),
            "us_per_node_median": float(gg.us_per_expanded_node.median()),
            "us_per_node_p10": float(gg.us_per_expanded_node.quantile(0.1)),
            "us_per_node_p90": float(gg.us_per_expanded_node.quantile(0.9)),
            "time_ms_median_of_medians": float(gg["median"].median()),
        })
    by = pd.DataFrame(rows)
    by["_o"] = by.algorithm_key.map(ALGO_ORDER.index)
    by = by.sort_values(["_o", "grid_size"]).drop(columns="_o")

    # Batch duration vs the calibration target, and single-batch spikes.
    t = timings.copy()
    t["batch_ms"] = t.iterations * t.time_ms_per_search
    t["rel_to_median"] = t.time_ms_per_search / t.groupby(["random_seed", "algorithm_key"]).time_ms_per_search.transform("median")
    spikes_per_pair = (t.rel_to_median > OUTLIER_FACTOR).groupby([t.random_seed, t.algorithm_key]).sum()
    overall = {
        "n_batches": len(t),
        "batch_ms_median": float(t.batch_ms.median()), "batch_ms_p10": float(t.batch_ms.quantile(0.1)),
        "batch_ms_min": float(t.batch_ms.min()), "batch_ms_max": float(t.batch_ms.max()),
        "share_batches_below_min_batch_ms": float((t.batch_ms < cfg["min_batch_ms"]).mean()),
        "share_batches_below_1ms": float((t.batch_ms < 1).mean()),
        "outlier_factor": OUTLIER_FACTOR,
        "n_batches_over_outlier_factor_x_median": int((t.rel_to_median > OUTLIER_FACTOR).sum()),
        "n_map_algorithm_with_spike": int((spikes_per_pair > 0).sum()),
        "max_batch_over_median": float(t.rel_to_median.max()),
        # A warm-up problem would concentrate spikes / slow batches in the first repeats.
        "spikes_by_repeat_index": [int(x) for x in (t.rel_to_median > OUTLIER_FACTOR)
                                   .groupby(t.repeat_index).sum().sort_index()],
        "median_rel_to_median_by_repeat_index": [float(x) for x in t.groupby("repeat_index").rel_to_median
                                                 .median().sort_index()],
        "n_map_algorithm": len(v),
        "cv_median": float(v.cv.median()), "cv_p90": float(v.cv.quantile(0.9)), "cv_max": float(v.cv.max()),
        "iqr_over_median_median": float(v.iqr_over_median.median()),
        "iterations_min": int(v.timing_iterations.min()), "iterations_median": float(v.timing_iterations.median()),
        "iterations_max": int(v.timing_iterations.max()),
        "n_iterations_eq_1": int((v.timing_iterations == 1).sum()),
        "n_iterations_at_cap": int((v.timing_iterations == cfg["max_batch_iterations"]).sum()),
    }
    # log-log relationship between work and time (descriptive only).
    fits = []
    for key, gg in v.groupby("algorithm_key"):
        x, y = np.log10(gg.nodes_expanded), np.log10(gg["median"])
        slope, intercept = np.polyfit(x, y, 1)
        rho = gg[["nodes_expanded", "median"]].rank().corr().iloc[0, 1]
        fits.append({"algorithm_key": key, "n": len(gg), "loglog_slope": float(slope),
                     "loglog_intercept": float(intercept), "spearman_rho": float(rho)})
    x, y = np.log10(v.nodes_expanded), np.log10(v["median"])
    slope, intercept = np.polyfit(x, y, 1)
    fits.append({"algorithm_key": "all", "n": len(v), "loglog_slope": float(slope), "loglog_intercept": float(intercept),
                 "spearman_rho": float(v[["nodes_expanded", "median"]].rank().corr().iloc[0, 1])})
    fits = pd.DataFrame(fits)
    return v, by, overall, fits


def drives_analysis(dr: pd.DataFrame) -> tuple[pd.DataFrame, dict]:
    a = dr[dr.reachable].copy()
    a["distance_ratio"] = a.total_distance_m / a.planned_path_length_m
    a["extra_distance_m"] = a.total_distance_m - a.planned_path_length_m
    a["mean_speed_mps"] = a.total_distance_m / a.travel_time_s
    a["min_time_s"] = a.planned_path_length_m / ROBOT_MAX_SPEED_MPS
    a["time_ratio_vs_min"] = a.travel_time_s / a.min_time_s
    out = []
    for size, g in [("all", a)] + list(a.groupby("grid_width")):
        row = {"grid_size": size, "n_arrived": len(g)}
        for col in ["distance_ratio", "extra_distance_m", "mean_speed_mps", "time_ratio_vs_min", "planned_path_length_m"]:
            x = g[col]
            row.update({f"{col}_median": float(x.median()), f"{col}_p10": float(x.quantile(0.1)),
                        f"{col}_p90": float(x.quantile(0.9)), f"{col}_min": float(x.min()),
                        f"{col}_max": float(x.max())})
        lo, hi = boot_ci(g.distance_ratio)
        row["distance_ratio_median_ci_low"], row["distance_ratio_median_ci_high"] = lo, hi
        row["mean_speed_over_limit_median"] = float((g.mean_speed_mps / ROBOT_MAX_SPEED_MPS).median())
        out.append(row)
    nop = dr[~dr.reachable]
    slope, intercept = np.polyfit(a.planned_path_length_m, a.travel_time_s, 1)
    meta = {
        "n_drives": len(dr), "n_arrived": len(a), "n_no_path": int((dr.end_reason == "no_path").sum()),
        "n_unreachable_maps": len(nop), "no_path_matches_unreachable": bool((nop.end_reason == "no_path").all()
                                                                             and len(nop) == (dr.end_reason == "no_path").sum()),
        "replan_count_max": int(dr.replan_count.max()),
        "travel_time_vs_length_slope_s_per_m": float(slope), "travel_time_vs_length_intercept_s": float(intercept),
        "max_mean_speed_mps": float(a.mean_speed_mps.max()),
    }
    cols = ["run_id", "random_seed", "grid_width", "obstacle_density", "planned_path_length_m", "total_distance_m",
            "travel_time_s", "distance_ratio", "extra_distance_m", "mean_speed_mps", "time_ratio_vs_min"]
    return pd.DataFrame(out), meta, a[cols]


# --------------------------------------------------------------------------- figures


def fig_reachability(reach: pd.DataFrame, densities) -> None:
    fig, ax = new_fig(w=6.6, h=4.0)
    cell = reach[reach.grid_size != "all"]
    offsets = {20: -0.006, 50: 0.0, 100: 0.006}
    for size in (20, 50, 100):
        g = cell[cell.grid_size == size].sort_values("obstacle_density")
        x = g.obstacle_density + offsets[size]
        ax.errorbar(x * 100, g.reachable_rate * 100,
                    yerr=[(g.reachable_rate - g.wilson_low) * 100, (g.wilson_high - g.reachable_rate) * 100],
                    color=SIZE_COLOR[size], marker=SIZE_MARKER[size], markersize=5, linewidth=1.6, capsize=2.5,
                    elinewidth=1, label=f"{size}x{size}")
    ax.set_xticks([d * 100 for d in densities])
    ax.set_xlabel("Obstacle density (%)")
    ax.set_ylabel("Reachable maps (%)")
    ax.set_ylim(0, 105)
    ax.set_title("Reachable rate by density and grid size (n=40 maps per point, 95% Wilson CI)", fontsize=10, loc="left")
    legend(ax, title="Grid size", title_fontsize=8.5, loc="lower left")
    save_fig(fig, "01_reachability.png")


def fig_astar_vs_dijkstra(summary: pd.DataFrame, densities) -> None:
    cell = summary[(summary.grid_size != "all") & (summary.obstacle_density != "all")]
    fig, axes = new_fig(ncols=3, w=11.5, h=3.9, sharey=True)
    metrics = [("expanded", "Nodes expanded"), ("generated", "Nodes generated"), ("time", "Median planning time")]
    offsets = {20: -0.6, 50: 0.0, 100: 0.6}
    for ax, (prefix, title) in zip(axes, metrics):
        for size in (20, 50, 100):
            g = cell[cell.grid_size == size].sort_values("obstacle_density")
            x = g.obstacle_density.astype(float) * 100 + offsets[size]
            med = g[f"{prefix}_median"]
            ax.errorbar(x, med, yerr=[med - g[f"{prefix}_ci_low"], g[f"{prefix}_ci_high"] - med],
                        color=SIZE_COLOR[size], marker=SIZE_MARKER[size], markersize=5, linewidth=1.6,
                        capsize=2.5, elinewidth=1, label=f"{size}x{size}")
        ax.axhline(1, color=MUTED, linewidth=1, linestyle="--")
        ax.set_yscale("log")
        ax.yaxis.set_major_formatter(PLAIN)
        ax.yaxis.set_minor_formatter(PLAIN_MINOR)
        ax.set_xticks([d * 100 for d in densities])
        ax.set_xlabel("Obstacle density (%)")
        ax.set_title(f"{title}: A* / Dijkstra", fontsize=10, loc="left")
    axes[0].set_ylabel("Per-map ratio, median (log scale)")
    legend(axes[0], title="Grid size", title_fontsize=8.5, loc="lower right")
    fig.suptitle("A* relative to Dijkstra on reachable maps (median with 95% bootstrap CI; 1 = no difference)",
                 fontsize=10.5, color=INK, x=0.01, ha="left")
    save_fig(fig, "02_astar_vs_dijkstra.png")


def fig_weighted_tradeoff(wt: pd.DataFrame) -> None:
    fig, axes = new_fig(ncols=2, w=11.0, h=4.3)
    ax = axes[0]
    pooled = wt[(wt.grid_size == "all") & (wt.obstacle_density == "all")]
    by_size = wt[(wt.grid_size != "all") & (wt.obstacle_density == "all")]
    for key in WEIGHTED:
        g = by_size[by_size.algorithm_key == key].sort_values("grid_size")
        ax.plot(g.expanded_vs_astar_median, g.gap_mean * 100, color=ALGO_COLOR[key], linewidth=1, alpha=0.6)
        for _, r in g.iterrows():
            ax.errorbar(r.expanded_vs_astar_median, r.gap_mean * 100,
                        xerr=[[r.expanded_vs_astar_median - r.expanded_vs_astar_ci_low],
                              [r.expanded_vs_astar_ci_high - r.expanded_vs_astar_median]],
                        yerr=[[(r.gap_mean - r.gap_mean_ci_low) * 100], [(r.gap_mean_ci_high - r.gap_mean) * 100]],
                        color=ALGO_COLOR[key], marker=SIZE_MARKER[int(r.grid_size)], markersize=6,
                        markeredgecolor=SURFACE, markeredgewidth=0.8, linewidth=0, elinewidth=1, capsize=2)
        p = pooled[pooled.algorithm_key == key].iloc[0]
        ax.annotate(ALGO_LABEL[key], (g.expanded_vs_astar_median.iloc[-1], g.gap_mean.iloc[-1] * 100),
                    textcoords="offset points", xytext=(6, 4), fontsize=8.5, color=INK_2)
    ax.axvline(1, color=MUTED, linewidth=1, linestyle="--")
    ax.set_xscale("log")
    ax.xaxis.set_major_formatter(PLAIN)
    ax.xaxis.set_minor_formatter(PLAIN_MINOR)
    ax.set_xlabel("Nodes expanded vs A*, per-map median (log scale; 1 = same as A*)")
    ax.set_ylabel("Mean optimality gap (%)")
    ax.set_title("Work saved vs path quality lost (reachable maps)", fontsize=10, loc="left")
    handles = [plt.Line2D([], [], color=MUTED, marker=SIZE_MARKER[s], linestyle="", markersize=6, label=f"{s}x{s}")
               for s in (20, 50, 100)]
    handles += [plt.Line2D([], [], color=ALGO_COLOR[k], linewidth=2, label=ALGO_LABEL[k]) for k in WEIGHTED]
    legend(ax, handles=handles, loc="upper right", ncol=2)

    ax = axes[1]
    by_dens = wt[(wt.grid_size == "all") & (wt.obstacle_density != "all")]
    for key in WEIGHTED:
        g = by_dens[by_dens.algorithm_key == key].sort_values("obstacle_density")
        x = g.obstacle_density.astype(float) * 100
        ax.errorbar(x, g.share_gap_positive * 100,
                    yerr=[(g.share_gap_positive - g.share_gap_positive_wilson_low) * 100,
                          (g.share_gap_positive_wilson_high - g.share_gap_positive) * 100],
                    color=ALGO_COLOR[key], marker=ALGO_MARKER[key], markersize=5, linewidth=1.6, capsize=2.5,
                    elinewidth=1, label=ALGO_LABEL[key])
    ax.set_xticks(sorted(by_dens.obstacle_density.astype(float).unique() * 100))
    ax.set_xlabel("Obstacle density (%)")
    ax.set_ylabel("Maps with a suboptimal path (%)")
    ax.set_ylim(0, 100)
    ax.set_title("Share of maps with gap > 0 (all sizes pooled, 95% Wilson CI)", fontsize=10, loc="left")
    legend(ax, loc="upper left")
    save_fig(fig, "03_weighted_astar_tradeoff.png")


def fig_gap_ecdf(w: pd.DataFrame) -> None:
    fig, ax = new_fig(w=6.6, h=4.0)
    reach = w[w.reachable]
    for key, wt in WEIGHTED.items():
        gap = np.sort(reach[f"{key}__optimality_gap"].clip(lower=0).values) * 100
        y = np.arange(1, len(gap) + 1) / len(gap) * 100
        ax.step(gap, y, where="post", color=ALGO_COLOR[key], linewidth=2, label=f"{ALGO_LABEL[key]} (bound {wt - 1:.0%})")
    ax.set_xlabel("Optimality gap (%)  = (cost - optimal) / optimal")
    ax.set_ylabel("Maps with gap <= x (%)")
    ax.set_ylim(0, 101)
    ax.set_title(f"Distribution of optimality gap (reachable maps, n={len(reach)} each)", fontsize=10, loc="left")
    legend(ax, loc="lower right")
    save_fig(fig, "04_optimality_gap_ecdf.png")


def fig_time_vs_nodes(v: pd.DataFrame, fits: pd.DataFrame) -> None:
    fig, axes = new_fig(ncols=5, w=13.5, h=3.4, sharex=True, sharey=True)
    for ax, key in zip(axes, ALGO_ORDER):
        g = v[v.algorithm_key == key]
        ax.scatter(g.nodes_expanded, g["median"], s=7, color=ALGO_COLOR[key], alpha=0.55, linewidths=0)
        f = fits[fits.algorithm_key == key].iloc[0]
        ax.set_xscale("log")
        ax.set_yscale("log")
        ax.set_title(f"{ALGO_LABEL[key]}  (slope {f.loglog_slope:.2f}, n={int(f.n)})", fontsize=9.5, loc="left")
        ax.set_xlabel("Nodes expanded")
    axes[0].set_ylabel("Median planning time (ms)")
    fig.suptitle("Planning time vs work, one point per map (log-log; slope from least squares on log10 values)",
                 fontsize=10.5, color=INK, x=0.01, ha="left")
    save_fig(fig, "05_time_vs_nodes_expanded.png")


def fig_timing_variability(v: pd.DataFrame) -> None:
    fig, axes = new_fig(ncols=2, w=11.0, h=4.0)
    positions, data, colors, ticks, ticklabels = [], [], [], [], []
    for i, size in enumerate((20, 50, 100)):
        for j, key in enumerate(ALGO_ORDER):
            pos = i * 6 + j
            positions.append(pos)
            data.append(v[(v.grid_width == size) & (v.algorithm_key == key)].iqr_over_median.values * 100)
            colors.append(ALGO_COLOR[key])
        ticks.append(i * 6 + 2)
        ticklabels.append(f"{size}x{size}")
    ax = axes[0]
    bp = ax.boxplot(data, positions=positions, widths=0.7, patch_artist=True, showfliers=True,
                    flierprops={"markersize": 2, "markeredgecolor": MUTED, "alpha": 0.5},
                    medianprops={"color": INK, "linewidth": 1.2}, whiskerprops={"color": MUTED},
                    capprops={"color": MUTED})
    for patch, c in zip(bp["boxes"], colors):
        patch.set_facecolor(c)
        patch.set_edgecolor(SURFACE)
    ax.set_xticks(ticks, ticklabels)
    ax.set_yscale("log")
    ax.yaxis.set_major_formatter(PLAIN)
    ax.set_ylabel("IQR / median of 10 repeats (%, log scale)")
    ax.set_title("Within-map timing spread (robust: IQR / median)", fontsize=10, loc="left")
    handles = [plt.Rectangle((0, 0), 1, 1, color=ALGO_COLOR[k], label=ALGO_LABEL[k]) for k in ALGO_ORDER]
    fig.legend(handles=handles, loc="lower center", ncol=5, frameon=False, fontsize=8.5, labelcolor=INK_2,
               bbox_to_anchor=(0.5, 0.0))

    ax = axes[1]
    data = []
    for i, size in enumerate((20, 50, 100)):
        for j, key in enumerate(ALGO_ORDER):
            data.append(v[(v.grid_width == size) & (v.algorithm_key == key)].us_per_expanded_node.values)
    bp = ax.boxplot(data, positions=positions, widths=0.7, patch_artist=True, showfliers=True,
                    flierprops={"markersize": 2, "markeredgecolor": MUTED, "alpha": 0.5},
                    medianprops={"color": INK, "linewidth": 1.2}, whiskerprops={"color": MUTED},
                    capprops={"color": MUTED})
    for patch, c in zip(bp["boxes"], colors):
        patch.set_facecolor(c)
        patch.set_edgecolor(SURFACE)
    ax.set_xticks(ticks, ticklabels)
    ax.set_yscale("log")
    ax.yaxis.set_major_formatter(PLAIN)
    ax.set_ylabel("Median time per expanded node (us, log scale)")
    ax.set_title("Cost per expanded node", fontsize=10, loc="left")
    save_fig(fig, "06_timing_variability.png", rect=(0, 0.06, 1, 1))


def fig_drives(a: pd.DataFrame, slope: float, intercept: float) -> None:
    fig, axes = new_fig(ncols=2, w=11.0, h=4.0)
    ax = axes[0]
    bins = np.linspace(1.0, a.distance_ratio.max() * 1.0001, 30)
    for size in (20, 50, 100):
        g = a[a.grid_width == size]
        ax.hist(g.distance_ratio, bins=bins, histtype="step", linewidth=1.8, color=SIZE_COLOR[size],
                label=f"{size}x{size} (n={len(g)})")
    ax.set_xlabel("Driven distance / planned path length")
    ax.set_ylabel("Arrived runs")
    ax.set_title("Driven vs planned distance (arrived runs)", fontsize=10, loc="left")
    legend(ax, title="Grid size", title_fontsize=8.5, loc="upper right")

    ax = axes[1]
    for size in (20, 50, 100):
        g = a[a.grid_width == size]
        ax.scatter(g.planned_path_length_m, g.travel_time_s, s=9, color=SIZE_COLOR[size], alpha=0.7, linewidths=0,
                   marker=SIZE_MARKER[size], label=f"{size}x{size}")
    xs = np.array([0, a.planned_path_length_m.max()])
    ax.plot(xs, xs / ROBOT_MAX_SPEED_MPS, color=MUTED, linestyle="--", linewidth=1.2,
            label="length / 1.2 m/s (lower bound)")
    ax.plot(xs, intercept + slope * xs, color=INK_2, linewidth=1, label=f"least squares: {slope:.3f} s/m")
    ax.set_xlabel("Planned path length (m)")
    ax.set_ylabel("Travel time (s)")
    ax.set_title("Travel time vs planned length", fontsize=10, loc="left")
    legend(ax, loc="upper left")
    save_fig(fig, "07_planned_vs_driven.png")


# --------------------------------------------------------------------------- main


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", type=Path, default=DEFAULT_DATA, help="benchmark dataset directory")
    args = ap.parse_args()
    data_dir = args.data if args.data.is_absolute() else (Path.cwd() / args.data)
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    FIGURES_DIR.mkdir(parents=True, exist_ok=True)

    exp, maps, planning, timings, drives = load(data_dir)
    cfg = exp["config"]

    checks, dr = run_checks(exp, maps, planning, timings, drives)
    write_csv(checks, "data_quality_checks.csv")
    print(f"Dataset: {cfg['experiment_id']}  ({data_dir.relative_to(ROOT) if data_dir.is_relative_to(ROOT) else data_dir})")
    print(f"Rows: maps {len(maps)}, planning {len(planning)}, timings {len(timings)}, drives {len(drives)}")
    print(f"Data-quality checks: {int(checks.passed.sum())}/{len(checks)} passed")
    failed = checks[~checks.passed]
    if len(failed):
        for _, r in failed.iterrows():
            print(f"  FAIL: {r.check} ({r.detail})", file=sys.stderr)
        raise CheckFailed(f"{len(failed)} data-quality check(s) failed")

    densities = sorted(maps.obstacle_density.unique())
    w = wide(planning, maps)

    # RQ1 reachability
    reach = reachability(maps)
    write_csv(reach, "reachability.csv")

    # RQ2 A* vs Dijkstra (reachable, paired)
    ratios = paired_ratios(w, "astar", "dijkstra")
    write_csv(ratios, "astar_vs_dijkstra_per_map.csv")
    rr = ratios[ratios.reachable]
    avd = summarise_ratios(rr, LEVELS)
    write_csv(avd, "astar_vs_dijkstra_summary.csv")
    unreach_df, unreach_meta = unreachable_comparison(w)
    write_csv(unreach_df, "unreachable_maps_comparison.csv")

    # RQ3 weighted A*
    wt = weighted_tradeoff(w)
    write_csv(wt, "weighted_astar_tradeoff.csv")

    # timing quality
    v, tq, tq_overall, fits = timing_quality(timings, planning, cfg)
    write_csv(tq, "timing_quality_by_algorithm_size.csv")
    write_csv(fits, "time_vs_nodes_fit.csv")

    # RQ4 drives
    drv, drv_meta, drv_runs = drives_analysis(dr)
    write_csv(drv, "drives_summary.csv")
    write_csv(drv_runs, "drives_per_run.csv")

    # figures
    fig_reachability(reach, densities)
    fig_astar_vs_dijkstra(avd, densities)
    fig_weighted_tradeoff(wt)
    fig_gap_ecdf(w)
    fig_time_vs_nodes(v, fits)
    fig_timing_variability(v)
    a = dr[dr.reachable].copy()
    a["distance_ratio"] = a.total_distance_m / a.planned_path_length_m
    fig_drives(a, drv_meta["travel_time_vs_length_slope_s_per_m"], drv_meta["travel_time_vs_length_intercept_s"])

    # summary.json -- headline numbers quoted in the report
    def pick(df, **kv):
        q = df
        for k, val in kv.items():
            q = q[q[k].astype(str) == str(val)]
        assert len(q) == 1, kv
        return q.iloc[0].to_dict()

    cell = reach[reach.grid_size != "all"]
    avd_all = pick(avd, grid_size="all", obstacle_density="all")
    summary = {
        "dataset": {
            "experiment_id": cfg["experiment_id"], "git_commit": exp["environment"]["git_commit"],
            "git_dirty": exp["environment"]["git_dirty"], "node_version": exp["environment"]["node_version"],
            "os": exp["environment"]["os"], "cpu": exp["environment"]["cpu"], "clock": exp["environment"]["clock"],
            "counts": exp["counts"], "warmup_searches": cfg["warmup_searches"],
            "timing_repeats": cfg["timing_repeats"], "min_batch_ms": cfg["min_batch_ms"],
            "max_batch_iterations": cfg["max_batch_iterations"],
        },
        "analysis": {"bootstrap_seed": BOOTSTRAP_SEED, "bootstrap_resamples": BOOTSTRAP_RESAMPLES,
                     "ci_level": CI_LEVEL, "gap_tolerance": GAP_TOL, "cost_tolerance": COST_TOL},
        "data_quality": {"checks_passed": int(checks.passed.sum()), "checks_total": len(checks)},
        "reachability": {
            "n_reachable": int(maps.reachable.sum()), "n_unreachable": int((~maps.reachable).sum()),
            "all_reachable_up_to_density": float(max(d for d in densities
                                                     if (cell[cell.obstacle_density == d].reachable_rate == 1).all())),
            "by_density_all_sizes": {str(r.obstacle_density): {"rate": r.reachable_rate, "n": r.n_maps,
                                                               "wilson": [r.wilson_low, r.wilson_high]}
                                     for r in reach[reach.grid_size == "all"].itertuples()},
            "ci_width_range_at_density_0.4": [float(cell[cell.obstacle_density == 0.4].ci_width.min()),
                                              float(cell[cell.obstacle_density == 0.4].ci_width.max())],
        },
        "astar_vs_dijkstra_reachable": {
            "n_maps": int(avd_all["n_maps"]),
            "expanded_ratio_median": avd_all["expanded_median"],
            "expanded_ratio_ci": [avd_all["expanded_ci_low"], avd_all["expanded_ci_high"]],
            "generated_ratio_median": avd_all["generated_median"],
            "time_ratio_median": avd_all["time_median"],
            "time_ratio_ci": [avd_all["time_ci_low"], avd_all["time_ci_high"]],
            "share_time_ratio_lt_1": avd_all["share_time_ratio_lt_1"],
            "by_size": {str(r.grid_size): {"n": r.n_maps, "expanded_median": r.expanded_median,
                                           "expanded_ci": [r.expanded_ci_low, r.expanded_ci_high],
                                           "time_median": r.time_median, "time_ci": [r.time_ci_low, r.time_ci_high]}
                        for r in avd[(avd.grid_size != "all") & (avd.obstacle_density == "all")].itertuples()},
            "by_density": {str(r.obstacle_density): {"n": r.n_maps, "expanded_median": r.expanded_median,
                                                     "time_median": r.time_median}
                           for r in avd[(avd.grid_size == "all") & (avd.obstacle_density != "all")].itertuples()},
            "cost_equal_all_maps": True,
        },
        "unreachable_maps": {
            **unreach_meta,
            **{r.algorithm_key: {"time_vs_dijkstra_median": r.time_vs_dijkstra_median,
                                 "time_vs_dijkstra_ci": [r.time_vs_dijkstra_ci_low, r.time_vs_dijkstra_ci_high],
                                 "generated_vs_dijkstra_median": r.generated_vs_dijkstra_median,
                                 "share_time_ratio_gt_1": r.share_time_ratio_gt_1}
               for r in unreach_df.itertuples()},
        },
        "weighted_astar_pooled": {
            r.algorithm_key: {"n": r.n_maps, "expanded_vs_astar_median": r.expanded_vs_astar_median,
                              "expanded_vs_astar_ci": [r.expanded_vs_astar_ci_low, r.expanded_vs_astar_ci_high],
                              "time_vs_astar_median": r.time_vs_astar_median,
                              "time_vs_astar_ci": [r.time_vs_astar_ci_low, r.time_vs_astar_ci_high],
                              "share_gap_positive": r.share_gap_positive,
                              "share_gap_positive_wilson": [r.share_gap_positive_wilson_low,
                                                            r.share_gap_positive_wilson_high],
                              "gap_mean": r.gap_mean, "gap_median": r.gap_median, "gap_p90": r.gap_p90,
                              "gap_max": r.gap_max, "bound": r.theoretical_bound,
                              "share_expanded_more_than_astar": r.share_expanded_more_than_astar}
            for r in wt[(wt.grid_size == "all") & (wt.obstacle_density == "all")].itertuples()
        },
        "timing_quality": {**tq_overall,
                           "loglog_slope": {r.algorithm_key: r.loglog_slope for r in fits.itertuples()},
                           "spearman_rho_all": float(fits[fits.algorithm_key == "all"].spearman_rho.iloc[0])},
        "drives": {**drv_meta, **{f"size_{r['grid_size']}": {k: r[k] for k in (
            "n_arrived", "distance_ratio_median", "distance_ratio_median_ci_low", "distance_ratio_median_ci_high",
            "distance_ratio_min", "distance_ratio_max", "extra_distance_m_median", "mean_speed_mps_median",
            "mean_speed_mps_max", "time_ratio_vs_min_median")} for r in drv.to_dict("records")}},
        "not_available": {
            "dynamic_replanning": "all drives are auto runs on static maps; replan_count max = "
                                  f"{drv_meta['replan_count_max']}",
            "manual_drives": "no manual (browser) drive dataset is committed under data/",
        },
    }
    (RESULTS_DIR / "summary.json").write_text(json.dumps(r6(summary), indent=2, ensure_ascii=False) + "\n",
                                              encoding="utf-8", newline="\n")

    # console summary
    s = summary
    print("\n[RQ1] reachable rate by density (all sizes pooled, n=120 each):")
    for d, x in s["reachability"]["by_density_all_sizes"].items():
        print(f"  {float(d):.0%}: {x['rate']:.3f}  95% Wilson [{x['wilson'][0]:.3f}, {x['wilson'][1]:.3f}]")
    a2 = s["astar_vs_dijkstra_reachable"]
    print(f"\n[RQ2] A*/Dijkstra, reachable maps n={a2['n_maps']}: expanded ratio median "
          f"{a2['expanded_ratio_median']:.3f} CI {np.round(a2['expanded_ratio_ci'], 3).tolist()}, "
          f"time ratio median {a2['time_ratio_median']:.3f} CI {np.round(a2['time_ratio_ci'], 3).tolist()}")
    for k, x in a2["by_size"].items():
        print(f"  {k}x{k} (n={x['n']}): expanded {x['expanded_median']:.3f}, time {x['time_median']:.3f}")
    um = s["unreachable_maps"]
    print(f"  unreachable maps n={um['n_maps']}: nodes_expanded equal to Dijkstra -> {um['n_nodes_expanded_equal_dijkstra']}; "
          f"A* time/Dijkstra median {um['astar']['time_vs_dijkstra_median']:.3f}")
    print("\n[RQ3] weighted A* vs A* (reachable maps):")
    for k, x in s["weighted_astar_pooled"].items():
        print(f"  {ALGO_LABEL[k]}: expanded {x['expanded_vs_astar_median']:.3f}, time {x['time_vs_astar_median']:.3f}, "
              f"gap>0 {x['share_gap_positive']:.3f}, mean gap {x['gap_mean']:.4f}, max gap {x['gap_max']:.4f} "
              f"(bound {x['bound']})")
    tqs = s["timing_quality"]
    print(f"\n[Timing] CV of 10 repeats: median {tqs['cv_median']:.3f}, p90 {tqs['cv_p90']:.3f}; "
          f"iterations {tqs['iterations_min']}-{tqs['iterations_max']} (median {tqs['iterations_median']}); "
          f"rows with 1 iteration: {tqs['n_iterations_eq_1']}")
    print(f"  IQR/median median {tqs['iqr_over_median_median']:.3f}; batches > {OUTLIER_FACTOR}x own median: "
          f"{tqs['n_batches_over_outlier_factor_x_median']}/{tqs['n_batches']} (in {tqs['n_map_algorithm_with_spike']} "
          f"map-algorithm pairs); batches shorter than min_batch_ms: {tqs['share_batches_below_min_batch_ms']:.3f}")
    d4 = s["drives"]
    print(f"\n[RQ4] drives: arrived {d4['n_arrived']}, no_path {d4['n_no_path']} (matches unreachable: "
          f"{d4['no_path_matches_unreachable']}), replan max {d4['replan_count_max']}; distance ratio median "
          f"{d4['size_all']['distance_ratio_median']:.4f}, max {d4['size_all']['distance_ratio_max']:.4f}; "
          f"time/length slope {d4['travel_time_vs_length_slope_s_per_m']:.3f} s/m")
    print(f"\nWrote {len(list(RESULTS_DIR.glob('*')))} files to analysis/results, "
          f"{len(list(FIGURES_DIR.glob('*.png')))} figures to analysis/figures")
    return 0


if __name__ == "__main__":
    sys.exit(main())
