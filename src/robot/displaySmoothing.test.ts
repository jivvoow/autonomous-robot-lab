import { describe, expect, it } from 'vitest'
import { cellToWorld, GRID, type GridCell } from '../map/coordinates'
import { followPath, normalizeAngle, ROBOT_LIMITS, type Pose } from '../simulation/motion'
import { DISPLAY_SMOOTHING, displayPoseAt, smoothDisplayPose, type DisplayPose } from './displaySmoothing'

const FRAME = 1 / 60

function settle(display: DisplayPose, target: Pose, seconds: number, dt = FRAME): DisplayPose {
  let state = display
  const steps = Math.round(seconds / dt)
  for (let i = 0; i < steps; i++) state = smoothDisplayPose(state, target, dt)
  return state
}

/** Distance from point p to segment ab on the floor plane. */
function distanceToSegment(p: Pose, a: Pose, b: Pose): number {
  const abx = b.x - a.x
  const abz = b.z - a.z
  const lengthSq = abx * abx + abz * abz
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.z - a.z) * abz) / lengthSq))
  return Math.hypot(p.x - (a.x + t * abx), p.z - (a.z + t * abz))
}

/** Drives a cell path with the real kinematic model and smooths it like the 3D view does. */
function drive(path: GridCell[], dt = FRAME) {
  const start = cellToWorld(GRID, path[0])
  let state = { pose: { ...start, heading: 0 } as Pose, next: 0 }
  let display = displayPoseAt(state.pose)
  const polyline = path.map((cell) => ({ ...cellToWorld(GRID, cell), heading: 0 }))
  let maxLag = 0
  let maxOffPath = 0
  let maxKinematicOffPath = 0
  const offPath = (p: Pose) =>
    Math.min(...polyline.slice(1).map((b, i) => distanceToSegment(p, polyline[i], b)))
  for (let frame = 0; frame < 60 / dt && state.next < path.length; frame++) {
    state = followPath(GRID, path, state, ROBOT_LIMITS, dt).state
    display = smoothDisplayPose(display, state.pose, dt)
    maxLag = Math.max(maxLag, Math.hypot(display.x - state.pose.x, display.z - state.pose.z))
    maxOffPath = Math.max(maxOffPath, offPath(display))
    maxKinematicOffPath = Math.max(maxKinematicOffPath, offPath(state.pose))
  }
  return { state, display, maxLag, maxOffPath, maxKinematicOffPath }
}

// Straight run, 45° bends both ways, a 90° bend and a 135° reversal.
const BENDY_PATH: GridCell[] = [
  { col: 2, row: 2 },
  { col: 3, row: 2 },
  { col: 4, row: 2 },
  { col: 5, row: 3 },
  { col: 6, row: 4 },
  { col: 6, row: 5 },
  { col: 6, row: 6 },
  { col: 7, row: 6 },
  { col: 8, row: 6 },
  { col: 7, row: 7 },
  { col: 6, row: 8 },
]

describe('smoothDisplayPose', () => {
  it('starts exactly on the pose it is created from', () => {
    const pose = { x: 1, z: -2, heading: 0.5 }
    expect(smoothDisplayPose(displayPoseAt(pose), pose, FRAME)).toMatchObject(pose)
  })

  it('converges exactly onto a stationary pose', () => {
    const target = { x: 0.75, z: -1.25, heading: 1.2 }
    const display = settle(displayPoseAt({ x: 0.25, z: -1.25, heading: 0 }), target, 1)
    expect(display).toEqual({ ...target, vx: 0, vz: 0, vHeading: 0 })
  })

  it('does not overshoot a step change in position or heading', () => {
    const target = { x: 0.5, z: 0, heading: Math.PI / 2 }
    let display = displayPoseAt({ x: 0, z: 0, heading: 0 })
    for (let i = 0; i < 120; i++) {
      const previous = display
      display = smoothDisplayPose(display, target, FRAME)
      expect(display.x).toBeLessThanOrEqual(target.x)
      expect(display.x).toBeGreaterThanOrEqual(previous.x)
      expect(display.heading).toBeLessThanOrEqual(target.heading)
      expect(display.heading).toBeGreaterThanOrEqual(previous.heading)
    }
  })

  it('turns the short way across ±π', () => {
    const target = { x: 0, z: 0, heading: -Math.PI + 0.1 }
    let display = displayPoseAt({ x: 0, z: 0, heading: Math.PI - 0.1 })
    for (let i = 0; i < 120; i++) {
      display = smoothDisplayPose(display, target, FRAME)
      // Every intermediate heading stays within the 0.2 rad arc through ±π.
      expect(Math.abs(normalizeAngle(display.heading - Math.PI))).toBeLessThanOrEqual(0.1 + 1e-9)
      expect(display.heading).toBeGreaterThanOrEqual(-Math.PI)
      expect(display.heading).toBeLessThanOrEqual(Math.PI)
    }
    expect(display.heading).toBe(target.heading)
  })

  it('is close to frame-rate independent', () => {
    const from = displayPoseAt({ x: 0, z: 0, heading: 0 })
    const target = { x: 0.5, z: 0.25, heading: 1 }
    const at30 = settle(from, target, 0.1, 1 / 30)
    const at120 = settle(from, target, 0.1, 1 / 120)
    // A fixed target is solved exactly per step, so only the sampled duration differs.
    const exact = smoothDisplayPose(from, target, 0.1)
    for (const sample of [at30, at120]) {
      expect(sample.x).toBeCloseTo(exact.x, 2)
      expect(sample.z).toBeCloseTo(exact.z, 2)
      expect(sample.heading).toBeCloseTo(exact.heading, 2)
    }
  })

  it('jumps instead of animating a teleport', () => {
    const target = { x: 3, z: 3, heading: 0 }
    expect(smoothDisplayPose(displayPoseAt({ x: 0, z: 0, heading: 0 }), target, FRAME)).toMatchObject(target)
  })

  it('stays close to the kinematic pose and its cell path while driving bends', () => {
    for (const dt of [1 / 30, 1 / 60, 1 / 144]) {
      const { state, display, maxLag, maxOffPath, maxKinematicOffPath } = drive(BENDY_PATH, dt)
      expect(state.next).toBe(BENDY_PATH.length)
      // Trailing distance at full speed is 2·v/frequency; the rest of the budget is the bends.
      expect(maxLag).toBeLessThan((2 * ROBOT_LIMITS.maxSpeed) / DISPLAY_SMOOTHING.frequency + 0.01)
      // The kinematic robot itself leaves the cell polyline slightly while it finishes a turn
      // (it arcs below 35° of heading error); smoothing may not add noticeably to that.
      expect(maxOffPath).toBeLessThan(maxKinematicOffPath + 0.01)
      // After arrival the model settles exactly where the kinematic robot stopped.
      const settled = settle(display, state.pose, 1, dt)
      expect(settled.x).toBe(state.pose.x)
      expect(settled.z).toBe(state.pose.z)
      expect(settled.heading).toBe(state.pose.heading)
    }
  })
})
