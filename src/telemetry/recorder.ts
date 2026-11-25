import type { GridCell } from '../map/coordinates'
import type { GridMap } from '../map/gridMap'
import type { Pose } from '../simulation/motion'
import type { DriveStatus } from '../simulation/types'
import { mapId, snapshotMap } from './mapSnapshot'
import {
  MAX_SESSION_SAMPLES,
  SAMPLE_INTERVAL_MS,
  type DriveRun,
  type DriveSample,
  type MapSnapshot,
  type RunEndReason,
  type RunSource,
} from './schema'

/*
 * Drive recorder shared by manual (browser) and auto (headless) runs; see docs/DATA_SCHEMA.md.
 * The recorder owns the run clock (sum of frame dt, in simulation seconds). Distance and drive
 * time come from the caller's odometer so the numbers match what the caller displays.
 */

/**
 * Slack for sample-boundary comparisons, in ms. The clock is a float sum of frame steps, so six
 * 1/60 s steps can land a hair below 100 ms; this makes such steps hit the boundary deterministically.
 */
const BOUNDARY_EPSILON_MS = 1e-6

export interface RecorderOptions {
  source: RunSource
  /** Prefix for run ids, e.g. 'manual-<session>' or 'auto-<experiment>'; ids become `${prefix}-${n}` (n from 1). */
  runIdPrefix: string
  experimentId?: string | null
  sampleIntervalMs?: number
  maxSamples?: number
}

export interface RunStartInput {
  map: GridMap
  /** Origin cell of the first plan. */
  start: GridCell
  startPose: Pose
  goal: GridCell
  /** null = no path when the goal was set. */
  plannedPathLengthM: number | null
  /** ISO wall clock for manual runs, null for auto runs. */
  startedAt: string | null
  /** Planner of this run (default 'astar'). */
  algorithm?: DriveRun['algorithm']
}

export interface FrameInput {
  /** Simulation seconds since the previous frame. */
  dt: number
  pose: Pose
  /** Trip distance so far (caller's odometer, starts at 0 for the run). */
  cumulativeDistanceM: number
  /** Trip drive time so far (caller's, excludes pauses / idle). */
  travelTimeS: number
  currentWaypoint: number | null
  status: DriveStatus
}

export type RecordedRun = DriveRun & { map: MapSnapshot }

export interface RecorderSnapshot {
  runs: RecordedRun[]
  samples: DriveSample[]
}

export interface DriveRecorder {
  readonly activeRunId: string | null
  /** Starts a run and records its first sample at clock 0. Throws if a run is already active. */
  startRun(input: RunStartInput): string
  /** Counts a replan (including ones that found no path) and stores the new plan length. */
  recordReplan(plannedPathLengthM: number | null): void
  /** Advances the run clock by `dt` and samples on each crossed interval boundary. No-op without an active run. */
  recordFrame(frame: FrameInput): void
  /** Records the final sample and finalizes the run. No-op without an active run. */
  endRun(reason: RunEndReason, frame: Omit<FrameInput, 'dt'>, errorMessage?: string): void
  /** Completed runs plus the active run (as `in_progress`, still running); samples in recording order. */
  snapshot(): RecorderSnapshot
}

type FrameState = Omit<FrameInput, 'dt'>

interface ActiveRun {
  readonly base: Omit<
    RecordedRun,
    | 'last_planned_path_length_m'
    | 'total_distance_m'
    | 'travel_time_s'
    | 'paused_time_s'
    | 'elapsed_time_s'
    | 'replan_count'
    | 'arrival_success'
    | 'final_status'
    | 'end_reason'
    | 'sample_count'
    | 'samples_truncated'
    | 'error_message'
  >
  clockS: number
  pausedS: number
  replanCount: number
  lastPlannedPathLengthM: number | null
  frame: FrameState
  nextBoundaryMs: number
  sampleCount: number
  truncated: boolean
  /** Index in `samples` of this run's latest stored sample and the clock it was taken at. */
  lastSampleIndex: number | null
  lastSampleClockS: number
}

function assertFinite(value: number, name: string): void {
  if (!Number.isFinite(value)) throw new RangeError(`${name} must be a finite number, got ${value}`)
}

export function createDriveRecorder(options: RecorderOptions): DriveRecorder {
  const intervalMs = options.sampleIntervalMs ?? SAMPLE_INTERVAL_MS
  const maxSamples = options.maxSamples ?? MAX_SESSION_SAMPLES
  const experimentId = options.experimentId ?? null
  if (!(intervalMs > 0) || !Number.isFinite(intervalMs)) throw new RangeError('sampleIntervalMs must be > 0')

  const runs: RecordedRun[] = []
  const samples: DriveSample[] = []
  let runCounter = 0
  let active: ActiveRun | null = null

  function nextBoundaryAfter(clockMs: number): number {
    return (Math.floor((clockMs + BOUNDARY_EPSILON_MS) / intervalMs) + 1) * intervalMs
  }

  function buildSample(run: ActiveRun, frame: FrameState, previous: DriveSample | null, previousClockS: number): DriveSample {
    const dtS = run.clockS - previousClockS
    const speed = previous && dtS > 0 ? (frame.cumulativeDistanceM - previous.cumulative_distance_m) / dtS : 0
    return {
      run_id: run.base.run_id,
      elapsed_time_ms: run.clockS * 1000,
      position_x: frame.pose.x,
      position_z: frame.pose.z,
      heading_rad: frame.pose.heading,
      linear_speed_mps: speed,
      cumulative_distance_m: frame.cumulativeDistanceM,
      current_waypoint: frame.currentWaypoint,
      replan_count: run.replanCount,
      robot_status: frame.status,
    }
  }

  function takeSample(run: ActiveRun, frame: FrameState): void {
    if (samples.length >= maxSamples) {
      run.truncated = true
      return
    }
    const previous = run.lastSampleIndex === null ? null : samples[run.lastSampleIndex]
    samples.push(buildSample(run, frame, previous, run.lastSampleClockS))
    run.lastSampleIndex = samples.length - 1
    run.lastSampleClockS = run.clockS
    run.sampleCount++
  }

  /** Final sample: replaces a sample already taken at this exact clock instead of duplicating it. */
  function takeFinalSample(run: ActiveRun, frame: FrameState): void {
    const index = run.lastSampleIndex
    if (index === null || run.lastSampleClockS !== run.clockS) {
      takeSample(run, frame)
      return
    }
    // The run's sample before `index` (if any) is the reference for the replaced sample's speed.
    let previousIndex: number | null = null
    for (let i = index - 1; i >= 0; i--) {
      if (samples[i].run_id === run.base.run_id) {
        previousIndex = i
        break
      }
    }
    const previous = previousIndex === null ? null : samples[previousIndex]
    const previousClockS = previous ? previous.elapsed_time_ms / 1000 : 0
    samples[index] = buildSample(run, frame, previous, previousClockS)
  }

  function toRun(run: ActiveRun, reason: RunEndReason, errorMessage: string | null): RecordedRun {
    return {
      ...run.base,
      last_planned_path_length_m: run.lastPlannedPathLengthM,
      total_distance_m: run.frame.cumulativeDistanceM,
      travel_time_s: run.frame.travelTimeS,
      paused_time_s: run.pausedS,
      elapsed_time_s: run.clockS,
      replan_count: run.replanCount,
      arrival_success: reason === 'arrived',
      final_status: run.frame.status,
      end_reason: reason,
      sample_count: run.sampleCount,
      samples_truncated: run.truncated,
      error_message: errorMessage,
    }
  }

  function checkFrame(frame: FrameState): void {
    assertFinite(frame.pose.x, 'pose.x')
    assertFinite(frame.pose.z, 'pose.z')
    assertFinite(frame.pose.heading, 'pose.heading')
    assertFinite(frame.cumulativeDistanceM, 'cumulativeDistanceM')
    assertFinite(frame.travelTimeS, 'travelTimeS')
  }

  return {
    get activeRunId() {
      return active ? active.base.run_id : null
    },

    startRun(input) {
      if (active) throw new Error(`Run ${active.base.run_id} is still active; end it before starting another`)
      assertFinite(input.startPose.x, 'startPose.x')
      assertFinite(input.startPose.z, 'startPose.z')
      assertFinite(input.startPose.heading, 'startPose.heading')
      const map = snapshotMap(input.map)
      runCounter++
      const runId = `${options.runIdPrefix}-${runCounter}`
      const reachable = input.plannedPathLengthM !== null
      active = {
        base: {
          run_id: runId,
          source: options.source,
          experiment_id: experimentId,
          map_id: mapId(map),
          algorithm: input.algorithm ?? 'astar',
          grid_width: map.grid_width,
          grid_height: map.grid_height,
          cell_size_m: map.cell_size_m,
          obstacle_count: map.obstacles.length,
          start_col: input.start.col,
          start_row: input.start.row,
          start_x: input.startPose.x,
          start_z: input.startPose.z,
          goal_col: input.goal.col,
          goal_row: input.goal.row,
          planned_path_length_m: input.plannedPathLengthM,
          started_at: input.startedAt,
          map,
        },
        clockS: 0,
        pausedS: 0,
        replanCount: 0,
        lastPlannedPathLengthM: input.plannedPathLengthM,
        frame: {
          pose: input.startPose,
          cumulativeDistanceM: 0,
          travelTimeS: 0,
          currentWaypoint: reachable ? 0 : null,
          status: reachable ? 'moving' : 'unreachable',
        },
        nextBoundaryMs: intervalMs,
        sampleCount: 0,
        truncated: false,
        lastSampleIndex: null,
        lastSampleClockS: 0,
      }
      takeSample(active, active.frame)
      return runId
    },

    recordReplan(plannedPathLengthM) {
      if (!active) return
      active.replanCount++
      active.lastPlannedPathLengthM = plannedPathLengthM
    },

    recordFrame(frame) {
      if (!active) return
      if (!Number.isFinite(frame.dt) || frame.dt < 0) throw new RangeError(`dt must be finite and >= 0, got ${frame.dt}`)
      checkFrame(frame)
      const { dt, ...state } = frame
      active.clockS += dt
      if (state.status === 'paused') active.pausedS += dt
      active.frame = state
      const clockMs = active.clockS * 1000
      if (clockMs + BOUNDARY_EPSILON_MS >= active.nextBoundaryMs) {
        takeSample(active, state)
        // One sample per crossing, even when a long frame spans several intervals.
        active.nextBoundaryMs = nextBoundaryAfter(clockMs)
      }
    },

    endRun(reason, frame, errorMessage) {
      if (!active) return
      if (reason === 'in_progress') throw new Error("'in_progress' is only used for snapshots of an active run")
      checkFrame(frame)
      active.frame = frame
      takeFinalSample(active, frame)
      const message = reason === 'error' ? (errorMessage ?? 'Unknown error') : null
      runs.push(toRun(active, reason, message))
      active = null
    },

    snapshot() {
      const all = active ? [...runs, toRun(active, 'in_progress', null)] : [...runs]
      return { runs: all, samples: [...samples] }
    },
  }
}
