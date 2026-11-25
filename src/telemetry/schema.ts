import type { DriveStatus } from '../simulation/types'

/*
 * Drive telemetry schema (see docs/DATA_SCHEMA.md for field semantics).
 * Field names are snake_case so JSON keys and CSV headers match the analysis tooling.
 * Pure TypeScript: no React or Three.js imports.
 */

/** Bump the minor version for added fields, the major version for renamed/removed ones. */
export const TELEMETRY_SCHEMA_VERSION = '1.1.0'

/** Position samples are taken every 100 ms of simulation time (10 Hz). */
export const SAMPLE_INTERVAL_MS = 100

/** Fixed simulation step for automated (headless) runs: 60 Hz, deterministic. */
export const AUTO_DRIVE_DT_S = 1 / 60

/** Hard cap on samples kept in one browser session (~83 min of driving at 10 Hz). */
export const MAX_SESSION_SAMPLES = 50_000

/** Where a run came from: a person clicking in the 3D view, or the headless runner. */
export type RunSource = 'manual' | 'auto'

/**
 * Why a run ended.
 * - manual: `arrived`, `cancelled` (goal cleared), `superseded` (a new goal was set),
 *   `in_progress` (still running when the data was exported)
 * - auto: `arrived`, `no_path` (A* found no route at the start: a valid result, not a failure
 *   of the program), `timeout` (simulation-time budget exceeded), `error` (an exception was thrown)
 */
export type RunEndReason =
  | 'arrived'
  | 'cancelled'
  | 'superseded'
  | 'in_progress'
  | 'no_path'
  | 'timeout'
  | 'error'

/** Map at the start of a run. Kept in JSON only (too wide for CSV). */
export interface MapSnapshot {
  readonly grid_width: number
  readonly grid_height: number
  readonly cell_size_m: number
  /** Obstacle cells as [col, row], row-major order. */
  readonly obstacles: readonly (readonly [number, number])[]
}

/** One drive from goal assignment to its end. */
export interface DriveRun {
  readonly run_id: string
  readonly source: RunSource
  /** Experiment that produced an auto run; null for manual runs. */
  readonly experiment_id: string | null
  /** Deterministic hash of the map snapshot (dimensions, cell size, obstacle set). */
  readonly map_id: string
  /** Planner of the run: A* or the learned MLP policy (manual runs only; added in 1.1.0). */
  readonly algorithm: 'astar' | 'mlp_policy'
  readonly grid_width: number
  readonly grid_height: number
  readonly cell_size_m: number
  readonly obstacle_count: number
  readonly start_col: number
  readonly start_row: number
  /** Actual robot pose when the run started (may be off the start cell center mid-move). */
  readonly start_x: number
  readonly start_z: number
  readonly goal_col: number
  readonly goal_row: number
  /** Length of the first plan; null when the goal had no path when it was set. */
  readonly planned_path_length_m: number | null
  /** Length of the plan in effect at the end (after replans); null when the last plan found no path. */
  readonly last_planned_path_length_m: number | null
  /** Distance actually driven, summed from per-step position changes. */
  readonly total_distance_m: number
  /** Drive time: simulation time of steps where the robot moved or turned. */
  readonly travel_time_s: number
  /** Simulation time spent paused (manual runs only; always 0 for auto runs). */
  readonly paused_time_s: number
  /** Simulation time from start to end, including pauses and waiting without a path. */
  readonly elapsed_time_s: number
  readonly replan_count: number
  readonly arrival_success: boolean
  readonly final_status: DriveStatus
  readonly end_reason: RunEndReason
  readonly sample_count: number
  /** True when the session sample cap was hit during this run. */
  readonly samples_truncated: boolean
  /** Wall-clock start (ISO 8601) for manual runs; null for auto runs, which must be reproducible. */
  readonly started_at: string | null
  /** Error message when `end_reason` is `error`; otherwise null. */
  readonly error_message: string | null
}

/** A 10 Hz snapshot of the robot during a run. */
export interface DriveSample {
  readonly run_id: string
  /** Simulation time since the run started (includes pauses), in ms. */
  readonly elapsed_time_ms: number
  readonly position_x: number
  readonly position_z: number
  readonly heading_rad: number
  /** Mean speed since the previous sample: Δ cumulative distance / Δ time. 0 for the first sample. */
  readonly linear_speed_mps: number
  readonly cumulative_distance_m: number
  /** Index of the waypoint being driven toward in the current plan; null without a plan. */
  readonly current_waypoint: number | null
  readonly replan_count: number
  readonly robot_status: DriveStatus
}

/** Where a dataset was produced. Fields that don't apply to the producer are null. */
export interface DatasetEnvironment {
  readonly app_version: string
  /** Git commit when known (Node runner); null in the browser. */
  readonly git_commit: string | null
  readonly node_version: string | null
  readonly os: string | null
  readonly user_agent: string | null
}

export interface DriveDataset {
  readonly schema_version: string
  /** ISO 8601 wall-clock time the dataset was exported. */
  readonly generated_at: string
  readonly environment: DatasetEnvironment
  readonly sample_interval_ms: number
  readonly runs: readonly (DriveRun & { readonly map: MapSnapshot })[]
  readonly samples: readonly DriveSample[]
}

/** Column order for CSV export. */
export const DRIVE_RUN_COLUMNS: readonly (keyof DriveRun)[] = [
  'run_id',
  'source',
  'experiment_id',
  'map_id',
  'algorithm',
  'grid_width',
  'grid_height',
  'cell_size_m',
  'obstacle_count',
  'start_col',
  'start_row',
  'start_x',
  'start_z',
  'goal_col',
  'goal_row',
  'planned_path_length_m',
  'last_planned_path_length_m',
  'total_distance_m',
  'travel_time_s',
  'paused_time_s',
  'elapsed_time_s',
  'replan_count',
  'arrival_success',
  'final_status',
  'end_reason',
  'sample_count',
  'samples_truncated',
  'started_at',
  'error_message',
]

export const DRIVE_SAMPLE_COLUMNS: readonly (keyof DriveSample)[] = [
  'run_id',
  'elapsed_time_ms',
  'position_x',
  'position_z',
  'heading_rad',
  'linear_speed_mps',
  'cumulative_distance_m',
  'current_waypoint',
  'replan_count',
  'robot_status',
]
