import { normalizeAngle, type Pose } from '../simulation/motion'

/*
 * Display-only smoothing of the robot pose — presentation, not kinematics.
 *
 * The kinematic model (src/simulation/motion.ts) starts and stops instantly and turns at a
 * constant rate, which reads as mechanical snaps on screen. The 3D model is drawn from a
 * display pose that chases the kinematic pose with a critically damped spring, so starts,
 * stops and heading changes ease in and out without overshooting.
 *
 * Telemetry, recorded datasets and benchmarks always use the kinematic pose (`poseRef`);
 * the display pose never feeds back into the simulation.
 */

export interface DisplayPose {
  readonly x: number
  readonly z: number
  readonly heading: number
  /** Velocity of x / z, m/s. */
  readonly vx: number
  readonly vz: number
  /** Heading rate, rad/s. */
  readonly vHeading: number
}

export interface SmoothingParams {
  /**
   * Natural frequency of the spring, rad/s. Higher follows tighter: at constant speed v the
   * display trails the kinematic pose by 2·v/frequency.
   */
  readonly frequency: number
  /** Below this position (m) and speed (m/s) error the display snaps onto the kinematic pose. */
  readonly snapDistance: number
  /** Below this heading (rad) and turn-rate (rad/s) error the heading snaps. */
  readonly snapAngle: number
  /** A jump larger than this (m), e.g. a reset, is shown immediately instead of animated. */
  readonly teleportDistance: number
}

// 2·1.2 m/s / 22 rad/s ≈ 11 cm trailing distance at full speed: enough to round off starts,
// stops and turns, small enough that the model stays on its cell path at diagonal bends.
export const DISPLAY_SMOOTHING: SmoothingParams = {
  frequency: 22,
  snapDistance: 1e-4,
  snapAngle: 1e-4,
  teleportDistance: 1,
}

export function displayPoseAt(pose: Pose): DisplayPose {
  return { x: pose.x, z: pose.z, heading: pose.heading, vx: 0, vz: 0, vHeading: 0 }
}

/**
 * Exact solution of a critically damped spring over `dt` for a target held fixed during the
 * step. `offset` is the current value minus the target; returns the new offset and velocity.
 * Being exact (not an Euler step) keeps the motion stable and close to frame-rate independent.
 */
function springStep(offset: number, velocity: number, omega: number, dt: number): [number, number] {
  const decay = Math.exp(-omega * dt)
  const k = (velocity + omega * offset) * dt
  return [(offset + k) * decay, (velocity - omega * k) * decay]
}

/** Advances the display pose `dt` seconds toward the kinematic `target` pose. */
export function smoothDisplayPose(
  display: DisplayPose,
  target: Pose,
  dt: number,
  params: SmoothingParams = DISPLAY_SMOOTHING,
): DisplayPose {
  const dx = display.x - target.x
  const dz = display.z - target.z
  if (Math.hypot(dx, dz) > params.teleportDistance) return displayPoseAt(target)
  if (dt <= 0) return display

  const { frequency } = params
  let [ox, vx] = springStep(dx, display.vx, frequency, dt)
  let [oz, vz] = springStep(dz, display.vz, frequency, dt)
  // Shortest arc: the heading offset is wrapped so the model never spins the long way round.
  let [oh, vHeading] = springStep(normalizeAngle(display.heading - target.heading), display.vHeading, frequency, dt)

  if (Math.hypot(ox, oz) < params.snapDistance && Math.hypot(vx, vz) < params.snapDistance) {
    ox = oz = vx = vz = 0
  }
  if (Math.abs(oh) < params.snapAngle && Math.abs(vHeading) < params.snapAngle) {
    oh = vHeading = 0
  }

  return {
    x: target.x + ox,
    z: target.z + oz,
    heading: oh === 0 ? target.heading : normalizeAngle(target.heading + oh),
    vx,
    vz,
    vHeading,
  }
}
