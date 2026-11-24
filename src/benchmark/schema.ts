import type { AlgorithmId, SearchTermination } from '../pathfinding/types'

/*
 * Navigation benchmark schema (see docs/DATA_SCHEMA.md and docs/EXPERIMENT_DESIGN.md).
 * snake_case fields so JSON keys and CSV headers match the analysis tooling.
 * Pure TypeScript: runs unchanged in Node (npm run bench) and in a browser Web Worker.
 */

export const BENCHMARK_SCHEMA_VERSION = '1.0.0'

/** Bumped whenever generated maps for the same seed would change. */
export const MAP_GENERATOR_VERSION = 'uniform-random@1'

/** One planner configuration, e.g. weighted A* with w = 2. */
export interface AlgorithmConfig {
  readonly algorithm: AlgorithmId
  /** Only for weighted-astar. */
  readonly weight?: number
}

export interface BenchmarkConfig {
  readonly experiment_id: string
  /** Every map seed is derived deterministically from this. */
  readonly base_seed: number
  /** Square grid sizes in cells, e.g. [20, 50, 100]. */
  readonly grid_sizes: readonly number[]
  readonly cell_size_m: number
  /** Target obstacle densities in [0, 1), e.g. [0.05, 0.1, 0.2, 0.3, 0.4]. */
  readonly obstacle_densities: readonly number[]
  /** Maps generated per (grid size, density) cell of the design. */
  readonly maps_per_condition: number
  readonly algorithms: readonly AlgorithmConfig[]
  /** Untimed searches per algorithm before measurement, to let the JIT settle. */
  readonly warmup_searches: number
  /** Timed repeats per (map, algorithm); each repeat is one batch. */
  readonly timing_repeats: number
  /** A batch runs the same search enough times to last at least this long (timer resolution). */
  readonly min_batch_ms: number
  /** Upper bound on searches per batch. */
  readonly max_batch_iterations: number
  /** Also run a deterministic headless drive (A*) on every generated map. */
  readonly run_drives: boolean
}

export interface BenchmarkEnvironment {
  readonly app_version: string
  readonly git_commit: string | null
  /** True when the working tree had uncommitted changes. */
  readonly git_dirty: boolean | null
  readonly node_version: string | null
  readonly os: string | null
  readonly cpu: string | null
  readonly user_agent: string | null
  /** Name of the clock used for timing, e.g. 'performance.now'. */
  readonly clock: string
}

/** experiment.json */
export interface ExperimentRecord {
  readonly schema_version: string
  readonly map_generator_version: string
  /** ISO 8601 wall-clock time the run started (metadata only, never used in generation). */
  readonly started_at: string
  readonly finished_at: string
  readonly config: BenchmarkConfig
  readonly environment: BenchmarkEnvironment
  readonly counts: {
    /** All map records, including failed ones (`maps_failed` is a subset). */
    readonly maps: number
    readonly maps_failed: number
    /** All planning rows, including error rows (`planning_errors` is a subset). */
    readonly planning_results: number
    readonly planning_errors: number
    readonly timing_samples: number
    readonly drives: number
  }
}

/** maps.csv — one generated environment. */
export interface MapRecord {
  readonly experiment_id: string
  /** Hash of the generated layout (same algorithm as telemetry `map_id`); empty when generation failed. */
  readonly map_id: string
  readonly random_seed: number
  readonly grid_width: number
  readonly grid_height: number
  readonly cell_size_m: number
  /** Target density from the design. */
  readonly obstacle_density: number
  /** Null when generation failed (nothing was placed). */
  readonly obstacle_count: number | null
  /** obstacle_count / cells; null when generation failed. */
  readonly actual_density: number | null
  readonly start_col: number | null
  readonly start_row: number | null
  readonly goal_col: number | null
  readonly goal_row: number | null
  /** Octile distance start → goal in cells (lower bound on path cost). */
  readonly start_goal_octile: number | null
  /** From the Dijkstra reference search; null when generation failed. */
  readonly reachable: boolean | null
  readonly map_generation_method: string
  readonly generation_status: 'ok' | 'failed'
  readonly failure_reason: string | null
}

/** planning.csv — correctness metrics from one untimed search plus a summary of its timing batches. */
export interface PlanningRecord {
  readonly experiment_id: string
  readonly map_id: string
  /** Seed of the map (unique per map in a design); joins rows to maps.csv even when two layouts share a map_id. */
  readonly random_seed: number
  readonly grid_width: number
  readonly obstacle_density: number
  readonly algorithm: AlgorithmId
  /** Stable label, e.g. 'astar', 'dijkstra', 'weighted-astar-w2'. */
  readonly algorithm_key: string
  /** Weight actually used in f = g + w·h (0 Dijkstra, 1 A*); null when the configuration was rejected (error row). */
  readonly heuristic_weight: number | null
  /** JSON string of the AlgorithmConfig. */
  readonly algorithm_parameters: string
  /** SearchTermination, or 'error' when the search threw (program error). */
  readonly termination_reason: SearchTermination | 'error'
  readonly error_message: string | null
  readonly path_found: boolean
  /** Cost in cell units. */
  readonly path_cost: number | null
  readonly path_length_m: number | null
  /** Number of cells in the path (start and goal included). */
  readonly path_cells: number | null
  readonly nodes_expanded: number | null
  readonly nodes_generated: number | null
  /** Dijkstra cost on the same map (verified optimum); null when unreachable or failed. */
  readonly reference_cost: number | null
  /** (path_cost − reference_cost) / reference_cost; null unless both exist and reference_cost > 0. */
  readonly optimality_gap: number | null
  /** Searches per timing batch. */
  readonly timing_iterations: number | null
  /** Batches actually measured: 0 for error rows or searches that were not timed. */
  readonly timing_repeats: number
  /** Summary of the raw per-search times in timings.csv (ms). Null when not timed. */
  readonly planning_time_ms_median: number | null
  readonly planning_time_ms_mean: number | null
  readonly planning_time_ms_min: number | null
  readonly planning_time_ms_p90: number | null
}

/** timings.csv — raw measurements: one row per timed batch. */
export interface TimingSample {
  readonly experiment_id: string
  readonly map_id: string
  /** Seed of the map; see PlanningRecord.random_seed. */
  readonly random_seed: number
  readonly algorithm_key: string
  readonly repeat_index: number
  readonly iterations: number
  /** Batch wall time divided by iterations (ms per search). */
  readonly time_ms_per_search: number
}
