import { cellToWorld, isInBounds, type GridCell } from '../map/coordinates'
import type { GridMap } from '../map/gridMap'
import { findPath, pathCost } from '../pathfinding/aStar'
import { followPath, ROBOT_LIMITS, type FollowState, type MotionLimits } from '../simulation/motion'
import { createDriveRecorder, type FrameInput, type RecorderSnapshot } from './recorder'
import { AUTO_DRIVE_DT_S } from './schema'

/*
 * Deterministic headless drive: fixed time step, no wall clock, no randomness.
 * Same input → byte-identical snapshot. The map is static, so A* runs once (no replanning).
 */

const DEFAULT_MAX_SIM_TIME_S = 600
/** Robot heading at the start cell (faces +Z). */
const START_HEADING = 0
/** Tolerance when comparing step-count × dt with the time budget. */
const TIME_EPSILON_S = 1e-9

export interface HeadlessDriveInput {
  map: GridMap
  start: GridCell
  goal: GridCell
  runIdPrefix: string
  experimentId?: string | null
  /** Fixed simulation step in seconds (default AUTO_DRIVE_DT_S). */
  dt?: number
  /** Simulation-time budget; the run ends as `timeout` when it is used up (default 600 s). */
  maxSimTimeS?: number
  limits?: MotionLimits
}

/**
 * Plans with A* and drives the path with the same `followPath` kinematics as the 3D view,
 * recording exactly one run. Distance and drive time accumulate as in RobotController:
 * `moved` every step, `dt` only for steps where the robot moved or turned.
 * - no path → `no_path` (a valid result); exception → `error` with its message.
 * - start/goal outside the grid is an invalid input and ends as `error`, not `no_path`.
 */
export function simulateDrive(input: HeadlessDriveInput): RecorderSnapshot {
  const { map, start, goal } = input
  const dt = input.dt ?? AUTO_DRIVE_DT_S
  const maxSimTimeS = input.maxSimTimeS ?? DEFAULT_MAX_SIM_TIME_S
  const limits = input.limits ?? ROBOT_LIMITS
  const spec = map.spec

  const recorder = createDriveRecorder({
    source: 'auto',
    runIdPrefix: input.runIdPrefix,
    experimentId: input.experimentId ?? null,
  })

  const startPose = { ...cellToWorld(spec, start), heading: START_HEADING }
  let last: Omit<FrameInput, 'dt'> = {
    pose: startPose,
    cumulativeDistanceM: 0,
    travelTimeS: 0,
    currentWaypoint: null,
    status: 'unreachable',
  }

  try {
    const inBounds = isInBounds(spec, start) && isInBounds(spec, goal)
    const path = inBounds ? findPath(map, start, goal) : null
    const planned = path ? pathCost(path) * spec.cellSize : null

    recorder.startRun({ map, start, startPose, goal, plannedPathLengthM: planned, startedAt: null })

    // Checked after startRun so an invalid input is still recorded as an `error` run.
    if (!Number.isFinite(dt) || dt <= 0) throw new RangeError(`dt must be a positive finite number, got ${dt}`)
    if (!Number.isFinite(maxSimTimeS) || maxSimTimeS < 0) throw new RangeError(`maxSimTimeS must be >= 0, got ${maxSimTimeS}`)
    if (!inBounds) {
      throw new RangeError(
        `start (${start.col}, ${start.row}) or goal (${goal.col}, ${goal.row}) is outside the ${spec.cols}x${spec.rows} grid`,
      )
    }

    if (!path) {
      recorder.endRun('no_path', last)
      return recorder.snapshot()
    }

    let state: FollowState = { pose: startPose, next: 0 }
    let distance = 0
    let travel = 0
    last = { ...last, currentWaypoint: 0, status: 'moving' }

    for (let steps = 1; ; steps++) {
      const step = followPath(spec, path, state, limits, dt)
      state = step.state
      if (step.active) {
        distance += step.moved
        travel += dt
      }
      const finished = state.next >= path.length
      const frame: Omit<FrameInput, 'dt'> = {
        pose: state.pose,
        cumulativeDistanceM: distance,
        travelTimeS: travel,
        // Past the last waypoint there is nothing left to drive toward.
        currentWaypoint: finished ? null : state.next,
        status: finished ? 'arrived' : 'moving',
      }
      recorder.recordFrame({ dt, ...frame })
      // Updated only after the recorder accepted the frame, so an `error` run ends on valid data.
      last = frame
      if (finished) {
        recorder.endRun('arrived', last)
        break
      }
      if (steps * dt >= maxSimTimeS - TIME_EPSILON_S) {
        recorder.endRun('timeout', last)
        break
      }
    }
  } catch (error) {
    if (recorder.activeRunId === null) throw error
    recorder.endRun('error', last, error instanceof Error ? error.message : String(error))
  }
  return recorder.snapshot()
}
