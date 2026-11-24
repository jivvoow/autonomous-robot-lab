import type { DriveRun } from '../telemetry/schema'
import type { BenchmarkConfig, ExperimentRecord, MapRecord, PlanningRecord, TimingSample } from './schema'

/*
 * Contracts for the browser Experiments / Analytics views (Phase 8).
 * Types and documented signatures only; implementations live in sibling modules:
 *   - datasetLoader.ts   loadCommittedDataset(), parseExperimentFiles()
 *   - aggregate.ts       summarize()
 *   - workerClient.ts    startBenchmarkInWorker()  (+ benchmark.worker.ts)
 * Everything shown in the UI must be computed from ExperimentData — never hard-coded.
 */

/** One experiment's tables, typed (CSV strings parsed back into records). */
export interface ExperimentData {
  /** Where the data came from, for labelling in the UI. */
  readonly source: 'committed' | 'browser'
  readonly experiment: ExperimentRecord
  readonly maps: readonly MapRecord[]
  readonly planning: readonly PlanningRecord[]
  /** May be empty when not loaded (raw timings are large and not needed for the charts). */
  readonly timings: readonly TimingSample[]
  readonly drives: readonly DriveRun[]
}

/** Empty arrays mean "no restriction". */
export interface AnalyticsFilter {
  readonly gridSizes: readonly number[]
  readonly densities: readonly number[]
  /** algorithm_key values, e.g. 'astar', 'dijkstra', 'weighted-astar-w2'. */
  readonly algorithmKeys: readonly string[]
}

/** A median with a seeded percentile-bootstrap 95% CI (null CI when n < 2). */
export interface MedianWithCi {
  readonly n: number
  readonly median: number | null
  readonly ciLow: number | null
  readonly ciHigh: number | null
}

/** Reachable share of generated maps for one (grid size, density) cell, with a 95% Wilson interval. */
export interface ReachabilityCell {
  readonly gridSize: number
  readonly density: number
  readonly reachable: number
  readonly total: number
  readonly rate: number | null
  readonly wilsonLow: number | null
  readonly wilsonHigh: number | null
}

/**
 * Per-map paired ratio algorithm / baseline on reachable maps (both found a path),
 * summarised as the median of per-map ratios.
 * Baseline is 'dijkstra' for every algorithm (Dijkstra / Dijkstra is omitted).
 */
export interface RatioCell {
  readonly algorithmKey: string
  /** null = all sizes pooled. */
  readonly gridSize: number | null
  /** null = all densities pooled. */
  readonly density: number | null
  readonly nodesExpanded: MedianWithCi
  readonly planningTimeMs: MedianWithCi
}

/** Path quality vs the Dijkstra optimum on reachable maps. */
export interface QualityCell {
  readonly algorithmKey: string
  readonly gridSize: number | null
  readonly n: number
  /** Share of maps with optimality_gap > 1e-9. */
  readonly shareSuboptimal: number | null
  readonly meanGap: number | null
  readonly maxGap: number | null
}

/** Headline counts of the filtered data. */
export interface AnalyticsCounts {
  readonly maps: number
  readonly mapsFailed: number
  readonly reachableMaps: number
  readonly planningRows: number
  readonly planningErrors: number
  readonly drives: number
  readonly drivesArrived: number
}

export interface AnalyticsSummary {
  readonly counts: AnalyticsCounts
  /** Available filter values present in the data (sorted). */
  readonly available: { readonly gridSizes: number[]; readonly densities: number[]; readonly algorithmKeys: string[] }
  readonly reachability: ReachabilityCell[]
  /**
   * For every non-Dijkstra algorithm: per (size, density), per size (density null),
   * per density with the filtered sizes pooled (size null), and fully pooled (both null).
   */
  readonly ratios: RatioCell[]
  /** Per algorithm: per size and pooled. */
  readonly quality: QualityCell[]
  /** Planned vs driven distance on arrived drives: median of total_distance_m / planned_path_length_m. */
  readonly driveDistanceRatio: MedianWithCi
}

/** Messages between the Experiments view and benchmark.worker.ts. */
export type WorkerRequest = { readonly type: 'run'; readonly config: BenchmarkConfig; readonly appVersion: string }

export type WorkerResponse =
  | { readonly type: 'progress'; readonly phase: 'warmup' | 'maps'; readonly done: number; readonly total: number }
  /** CSV/JSON texts ready for download plus the typed data for Analytics. */
  | { readonly type: 'done'; readonly data: ExperimentData; readonly files: Readonly<Record<string, string>> }
  | { readonly type: 'error'; readonly message: string }
