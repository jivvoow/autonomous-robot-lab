import { cellToWorld, type GridCell, type GridSpec, type WorldPoint } from '../map/coordinates'

/*
 * Kinematic motion for the virtual robot — not a physics model.
 * The robot behaves like a differential-drive base: it turns toward the target,
 * rotating in place when the heading error is large, and drives forward otherwise.
 *
 * `heading` is the yaw around +Y in radians, matching Three.js `rotation.y`:
 * heading 0 faces +Z (the robot's local forward), heading π/2 faces +X.
 */

export interface Pose {
  readonly x: number
  readonly z: number
  readonly heading: number
}

export interface MotionLimits {
  /** Forward speed, m/s. */
  readonly maxSpeed: number
  /** Turn rate, rad/s. */
  readonly maxTurnRate: number
}

export interface MotionStep {
  readonly pose: Pose
  readonly arrived: boolean
}

/** Motion limits of the virtual robot, shared by the 3D view and headless runs. */
export const ROBOT_LIMITS: MotionLimits = { maxSpeed: 1.2, maxTurnRate: 3.5 }

/** Beyond this heading error the robot stops and turns in place instead of driving an arc. */
const TURN_IN_PLACE_ANGLE = (35 * Math.PI) / 180
/** Distance at which the robot counts as on the target, in meters. */
export const ARRIVAL_TOLERANCE = 1e-3

/** Wraps an angle to (-π, π]. */
export function normalizeAngle(angle: number): number {
  const wrapped = angle - 2 * Math.PI * Math.floor((angle + Math.PI) / (2 * Math.PI))
  return wrapped === -Math.PI ? Math.PI : wrapped
}

/** Heading that faces from one point toward another. */
export function headingTo(from: WorldPoint, to: WorldPoint): number {
  return Math.atan2(to.x - from.x, to.z - from.z)
}

/** Advances the pose toward `target` by `dt` seconds. */
export function stepToward(
  pose: Pose,
  target: WorldPoint,
  limits: MotionLimits,
  dt: number,
): MotionStep {
  const dx = target.x - pose.x
  const dz = target.z - pose.z
  const distance = Math.hypot(dx, dz)

  if (distance <= ARRIVAL_TOLERANCE) {
    return { pose: { ...pose, x: target.x, z: target.z }, arrived: true }
  }
  if (dt <= 0) return { pose, arrived: false }

  const error = normalizeAngle(headingTo(pose, target) - pose.heading)
  const maxTurn = limits.maxTurnRate * dt
  const heading = normalizeAngle(pose.heading + Math.max(-maxTurn, Math.min(maxTurn, error)))
  const remainingError = Math.abs(normalizeAngle(headingTo(pose, target) - heading))

  if (remainingError > TURN_IN_PLACE_ANGLE) {
    return { pose: { ...pose, heading }, arrived: false }
  }

  // Scaling speed by the heading error makes the robot ease into straight driving.
  const travel = limits.maxSpeed * Math.cos(remainingError) * dt
  if (travel >= distance) {
    return { pose: { x: target.x, z: target.z, heading }, arrived: true }
  }
  return {
    pose: {
      x: pose.x + Math.sin(heading) * travel,
      z: pose.z + Math.cos(heading) * travel,
      heading,
    },
    arrived: false,
  }
}

export interface FollowState {
  readonly pose: Pose
  /** Index of the waypoint being driven toward; `path.length` once the path is finished. */
  readonly next: number
}

export interface FollowStep {
  readonly state: FollowState
  /** Distance moved during this step, in meters. */
  readonly moved: number
  /** True when the step changed the pose at all (moved or turned). */
  readonly active: boolean
  /** True when this step reached a waypoint (`state.next` advanced). */
  readonly reachedWaypoint: boolean
}

/**
 * Advances a robot along a cell path for `dt` seconds: one `stepToward` toward the
 * current waypoint's cell center, advancing to the next waypoint on arrival.
 * Leftover time after reaching a waypoint is not carried over to the next one.
 */
export function followPath(
  spec: GridSpec,
  path: readonly GridCell[],
  state: FollowState,
  limits: MotionLimits,
  dt: number,
): FollowStep {
  if (state.next >= path.length) {
    return { state, moved: 0, active: false, reachedWaypoint: false }
  }
  const step = stepToward(state.pose, cellToWorld(spec, path[state.next]), limits, dt)
  const moved = Math.hypot(step.pose.x - state.pose.x, step.pose.z - state.pose.z)
  return {
    state: { pose: step.pose, next: step.arrived ? state.next + 1 : state.next },
    moved,
    active: moved > 0 || step.pose.heading !== state.pose.heading,
    reachedWaypoint: step.arrived,
  }
}
