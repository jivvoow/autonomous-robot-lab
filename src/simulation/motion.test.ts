import { describe, expect, it } from 'vitest'
import { followPath, headingTo, normalizeAngle, stepToward, type Pose } from './motion'

const LIMITS = { maxSpeed: 1, maxTurnRate: Math.PI }
const DT = 1 / 60

function run(start: Pose, target: { x: number; z: number }, maxSteps = 2000) {
  let pose = start
  for (let i = 0; i < maxSteps; i++) {
    const step = stepToward(pose, target, LIMITS, DT)
    pose = step.pose
    if (step.arrived) return { pose, steps: i + 1 }
  }
  return { pose, steps: Infinity }
}

describe('normalizeAngle', () => {
  it('wraps into (-π, π]', () => {
    expect(normalizeAngle(0)).toBe(0)
    expect(normalizeAngle(Math.PI)).toBeCloseTo(Math.PI)
    expect(normalizeAngle(-Math.PI)).toBeCloseTo(Math.PI)
    expect(normalizeAngle(3 * Math.PI)).toBeCloseTo(Math.PI)
    expect(normalizeAngle(1.5 * Math.PI)).toBeCloseTo(-0.5 * Math.PI)
    expect(normalizeAngle(-2.5 * Math.PI)).toBeCloseTo(-0.5 * Math.PI)
  })
})

describe('headingTo', () => {
  it('uses heading 0 for +Z and π/2 for +X', () => {
    expect(headingTo({ x: 0, z: 0 }, { x: 0, z: 1 })).toBeCloseTo(0)
    expect(headingTo({ x: 0, z: 0 }, { x: 1, z: 0 })).toBeCloseTo(Math.PI / 2)
    expect(headingTo({ x: 0, z: 0 }, { x: -1, z: 0 })).toBeCloseTo(-Math.PI / 2)
  })
})

describe('stepToward', () => {
  it('reports arrival immediately when already on the target', () => {
    const pose = { x: 1, z: 2, heading: 0.3 }
    const step = stepToward(pose, { x: 1, z: 2 }, LIMITS, DT)
    expect(step.arrived).toBe(true)
    expect(step.pose).toEqual(pose)
  })

  it('does not move when dt is zero', () => {
    const pose = { x: 0, z: 0, heading: 0 }
    expect(stepToward(pose, { x: 0, z: 1 }, LIMITS, 0)).toEqual({ pose, arrived: false })
  })

  it('drives straight ahead at max speed when already facing the target', () => {
    const step = stepToward({ x: 0, z: 0, heading: 0 }, { x: 0, z: 5 }, LIMITS, 0.5)
    expect(step.arrived).toBe(false)
    expect(step.pose.x).toBeCloseTo(0)
    expect(step.pose.z).toBeCloseTo(0.5)
  })

  it('turns in place when the target is behind', () => {
    const step = stepToward({ x: 0, z: 0, heading: 0 }, { x: 0, z: -5 }, LIMITS, DT)
    expect(step.pose.x).toBe(0)
    expect(step.pose.z).toBe(0)
    expect(Math.abs(step.pose.heading)).toBeCloseTo(LIMITS.maxTurnRate * DT)
  })

  it('never turns faster than the turn-rate limit', () => {
    const step = stepToward({ x: 0, z: 0, heading: 0 }, { x: 5, z: 0 }, LIMITS, 0.1)
    expect(step.pose.heading).toBeCloseTo(LIMITS.maxTurnRate * 0.1)
  })

  it('snaps exactly onto the target instead of overshooting', () => {
    const step = stepToward({ x: 0, z: 0, heading: 0 }, { x: 0, z: 0.2 }, LIMITS, 1)
    expect(step.arrived).toBe(true)
    expect(step.pose.x).toBe(0)
    expect(step.pose.z).toBe(0.2)
  })

  it.each([
    { x: 4, z: 4 },
    { x: -4.75, z: 4.75 },
    { x: 0, z: -3 },
    { x: 0.1, z: -0.1 },
  ])('reaches target %o from any heading', (target) => {
    for (const heading of [0, Math.PI / 2, Math.PI, -2]) {
      const { pose, steps } = run({ x: 0, z: 0, heading }, target)
      expect(steps).toBeLessThan(Infinity)
      expect(pose.x).toBe(target.x)
      expect(pose.z).toBe(target.z)
    }
  })

  it('takes about distance / speed when facing the target', () => {
    const { steps } = run({ x: 0, z: 0, heading: 0 }, { x: 0, z: 3 })
    expect(steps * DT).toBeCloseTo(3, 1)
  })
})

describe('followPath', () => {
  const spec = { cols: 6, rows: 6, cellSize: 0.5 }
  const path = [
    { col: 0, row: 0 },
    { col: 1, row: 1 },
    { col: 2, row: 1 },
  ]
  const startPose = { x: -1.25, z: -1.25, heading: 0 }

  it('does nothing once the path is finished', () => {
    const state = { pose: startPose, next: path.length }
    expect(followPath(spec, path, state, LIMITS, DT)).toEqual({
      state,
      moved: 0,
      active: false,
      reachedWaypoint: false,
    })
  })

  it('reaches every waypoint in order and ends on the last cell center', () => {
    let state = { pose: startPose, next: 0 }
    const reached: number[] = []
    let distance = 0
    for (let i = 0; i < 2000 && state.next < path.length; i++) {
      const step = followPath(spec, path, state, LIMITS, DT)
      distance += step.moved
      state = step.state
      if (step.reachedWaypoint) reached.push(state.next)
    }
    expect(reached).toEqual([1, 2, 3])
    expect(state.pose.x).toBe(-0.25)
    expect(state.pose.z).toBe(-0.75)
    // Planned length is √2 + 1 cells; the turn-in-place rule keeps the driven distance close to it.
    expect(distance).toBeGreaterThanOrEqual((Math.SQRT2 + 1) * 0.5 - 1e-9)
    expect(distance).toBeLessThan((Math.SQRT2 + 1) * 0.5 * 1.05)
  })

  it('reports turning without moving as active', () => {
    const behind = [{ col: 0, row: 0 }, { col: 0, row: 0 }]
    const state = { pose: { x: -1.25, z: -1.0, heading: 0 }, next: 0 }
    const step = followPath(spec, behind, state, LIMITS, DT)
    expect(step.moved).toBe(0)
    expect(step.active).toBe(true)
  })
})
